/**
 * opencode side of `copilot-web`: option resolution, credential-to-endpoint
 * mapping, and the `copilot_web_fetch` tool contract. Request building and
 * parsing are shared with pi in `lib/node/pi/copilot-web.ts`.
 *
 * Pure module - no opencode imports.
 */

import { appendFileSync, renameSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

import { ensureDirSync } from '../pi/atomic-write.ts';
import {
  buildHeaders,
  COPILOT_PROVIDER_ID,
  type CopilotEndpoint,
  copilotBaseUrlFromMetadata,
  copilotBaseUrlFromToken,
  DEFAULT_COPILOT_WEB_MODEL,
  DEFAULT_TIMEOUT_MS,
} from '../pi/copilot-web.ts';
import { isRecord } from '../pi/shared.ts';
import { createOptionReader, type EnvBag, type PluginOptionBag } from './plugin-options.ts';

export const OPENCODE_COPILOT_WEB_ENV_PREFIX = 'OPENCODE_COPILOT_WEB_';

/** Id of the websearch backend this plugin registers. */
export const COPILOT_WEBSEARCH_PROVIDER_ID = 'copilot';

export interface OpencodeCopilotWebConfig {
  enabled: boolean;
  /** Register the native `websearch` backend. */
  websearch: boolean;
  /** Make it the default backend when none is selected. */
  setDefault: boolean;
  /** Register the `copilot_web_fetch` tool. */
  fetchTool: boolean;
  model: string;
  timeoutMs: number;
  integrationID: string;
  /** Keep the tools on for every provider instead of only `providerID` models. */
  always: boolean;
  /** Provider whose models get the Copilot web tools. */
  providerID: string;
  /** Failure log path; undefined when logging is off. */
  logFile: string | undefined;
}

const LOG_OFF = new Set(['0', 'off', 'false', 'no', 'none']);

function str(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

/** `$XDG_STATE_HOME/opencode/copilot-web.log`, else under `~/.local/state`. */
export function defaultCopilotWebLogFile(env: EnvBag): string | undefined {
  const state = str(env.XDG_STATE_HOME) ?? (str(env.HOME) ? `${str(env.HOME)}/.local/state` : undefined);
  return state ? `${state}/opencode/copilot-web.log` : undefined;
}

export function resolveCopilotWebConfig(options: PluginOptionBag | undefined, env: EnvBag): OpencodeCopilotWebConfig {
  const read = createOptionReader(options, env, OPENCODE_COPILOT_WEB_ENV_PREFIX);
  const timeout = read.number('timeoutMs', DEFAULT_TIMEOUT_MS);
  const log = read.optionalString('log');
  return {
    enabled: read.bool('enabled', true),
    websearch: read.bool('websearch', true),
    setDefault: read.bool('setDefault', true),
    fetchTool: read.bool('fetchTool', true),
    model: read.string('model', DEFAULT_COPILOT_WEB_MODEL),
    timeoutMs: timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
    integrationID: read.string('integrationID', COPILOT_PROVIDER_ID),
    always: read.bool('always', false),
    providerID: read.string('providerID', COPILOT_PROVIDER_ID),
    logFile: log === undefined ? defaultCopilotWebLogFile(env) : LOG_OFF.has(log.toLowerCase()) ? undefined : log,
  };
}

/**
 * Map a resolved opencode credential (`Credential.Value`) to a Copilot
 * endpoint. opencode's Copilot OAuth stores the GitHub OAuth token (`gho_`) in
 * `refresh` (and `access`) and the API host in `metadata.apiEndpoint`; the
 * token is used as the bearer directly. A Copilot session token
 * (`...;proxy-ep=...`) names its own host instead.
 */
export function endpointFromCredential(credential: unknown): CopilotEndpoint | { error: string } {
  if (!isRecord(credential)) return { error: 'GitHub Copilot is not connected. Run `opencode auth login`.' };
  if (credential.type === 'key') {
    const token = str(credential.key);
    if (!token) return { error: 'The GitHub Copilot key credential is empty.' };
    return { token, baseUrl: copilotBaseUrlFromToken(token) ?? copilotBaseUrlFromMetadata(undefined) };
  }
  if (credential.type !== 'oauth') {
    return { error: `Unsupported GitHub Copilot credential type: ${String(credential.type)}` };
  }
  const token = str(credential.refresh) ?? str(credential.access);
  if (!token) return { error: 'The GitHub Copilot OAuth credential has no token. Sign in again.' };
  const metadata = isRecord(credential.metadata) ? credential.metadata : undefined;
  return { token, baseUrl: copilotBaseUrlFromToken(token) ?? copilotBaseUrlFromMetadata(metadata) };
}

/**
 * `copilot_internal/user` URL on the GitHub API: `api.github.com`, or
 * `api.<host>` for a GitHub Enterprise `enterpriseUrl`.
 */
export function copilotUserUrl(metadata: Readonly<Record<string, unknown>> | undefined): string {
  const enterprise = str(metadata?.enterpriseUrl)
    ?.replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  return `${enterprise ? `https://api.${enterprise}` : 'https://api.github.com'}/copilot_internal/user`;
}

/**
 * Ask GitHub which Copilot API host serves this OAuth token, the way opencode's
 * own Copilot provider does. The stored `metadata.apiEndpoint` goes stale when
 * the account changes plan (e.g. business to enterprise) and the old host then
 * answers 401. Returns undefined on any failure so callers keep the fallback.
 */
export async function discoverCopilotApiBase(
  token: string,
  metadata: Readonly<Record<string, unknown>> | undefined,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<string | undefined> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(5_000);
  try {
    const response = await fetchImpl(copilotUserUrl(metadata), {
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2025-04-01' },
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    const endpoints = isRecord(body) && isRecord(body.endpoints) ? body.endpoints : undefined;
    return str(endpoints?.api)?.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
}

/**
 * Responses models tried, in order, when the configured model is not offered
 * to the account (Copilot Free has a short list; Business / Enterprise admins
 * can disable models).
 */
export const COPILOT_WEB_MODEL_FALLBACKS: readonly string[] = [
  'gpt-6-luna',
  'gpt-5.6-luna',
  'gpt-6-sol',
  'gpt-5.6-sol',
];

/**
 * Model ids from a Copilot `/models` body that accept `/responses` and are not
 * disabled by policy. Undefined when the body is not a model list.
 */
export function responsesModelIds(body: unknown): Set<string> | undefined {
  if (!isRecord(body) || !Array.isArray(body.data)) return undefined;
  const ids = new Set<string>();
  for (const model of body.data) {
    if (!isRecord(model)) continue;
    const id = str(model.id);
    const endpoints = Array.isArray(model.supported_endpoints) ? model.supported_endpoints : [];
    const state = isRecord(model.policy) ? model.policy.state : undefined;
    if (id && endpoints.includes('/responses') && (state === undefined || state === 'enabled')) ids.add(id);
  }
  return ids;
}

/**
 * The configured model when the account offers it (or when the list is
 * unknown), else the first available fallback.
 */
export function pickCopilotWebModel(
  configured: string,
  available: ReadonlySet<string> | undefined,
  fallbacks: readonly string[] = COPILOT_WEB_MODEL_FALLBACKS,
): { model: string } | { error: string } {
  if (!available || available.has(configured)) return { model: configured };
  const fallback = fallbacks.find((id) => available.has(id));
  if (fallback) return { model: fallback };
  return {
    error: `Copilot model "${configured}" is not enabled for this account, and neither is any of ${fallbacks.join(', ')}. Set the copilot-web \`model\` option (OPENCODE_COPILOT_WEB_MODEL) to a GPT model your Copilot plan enables.`,
  };
}

async function fetchCopilotModels(
  endpoint: CopilotEndpoint,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch },
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeout = AbortSignal.timeout(10_000);
  try {
    const response = await fetchImpl(`${endpoint.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: buildHeaders(endpoint),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    return response.ok ? await response.json() : undefined;
  } catch {
    return undefined;
  }
}

export interface CopilotWebRoute {
  readonly endpoint: CopilotEndpoint;
  readonly model: string;
  /** Host and model lists were both fetched; worth reusing for this token. */
  readonly complete: boolean;
}

/**
 * Resolve where and with which model to send Copilot web requests: map the
 * credential, look up the account's live API host (OAuth tokens only), then
 * pick a Responses model the account offers. Lookup failures fall back to the
 * stored host and the configured model and mark the route incomplete.
 */
export async function resolveCopilotWebRoute(
  credential: unknown,
  configuredModel: string,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<CopilotWebRoute | { error: string }> {
  const resolved = endpointFromCredential(credential);
  if ('error' in resolved) return resolved;
  let endpoint: CopilotEndpoint = resolved;
  let complete = true;
  if (isRecord(credential) && credential.type === 'oauth' && !copilotBaseUrlFromToken(resolved.token)) {
    const metadata = isRecord(credential.metadata) ? credential.metadata : undefined;
    const baseUrl = await discoverCopilotApiBase(resolved.token, metadata, options);
    if (baseUrl) endpoint = { ...resolved, baseUrl };
    else complete = false;
  }
  const available = responsesModelIds(await fetchCopilotModels(endpoint, options));
  if (!available) complete = false;
  const picked = pickCopilotWebModel(configuredModel, available);
  if ('error' in picked) return picked;
  return { endpoint, model: picked.model, complete };
}

const LOG_MAX_BYTES = 1024 * 1024;

export interface CopilotWebFailure {
  readonly tool: string;
  readonly message: string;
  readonly status?: number;
  readonly model?: string;
  readonly host?: string;
}

/**
 * Append one failure line (JSONL) to the log. opencode reports every
 * `websearch` backend error as a generic "Unable to search the web", so this
 * is where the real reason lands. Best-effort; never throws.
 */
export function logCopilotWebFailure(path: string | undefined, failure: CopilotWebFailure, now = new Date()): void {
  if (!path) return;
  try {
    ensureDirSync(dirname(path));
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      size = 0;
    }
    if (size > LOG_MAX_BYTES) renameSync(path, `${path}.1`);
    appendFileSync(path, `${JSON.stringify({ ts: now.toISOString(), ...failure })}\n`);
  } catch {
    // logging must never mask the original failure
  }
}

export const FETCH_TOOL_NAME = 'copilot_web_fetch';

export const FETCH_TOOL_DESCRIPTION =
  "Have GitHub Copilot open one URL server-side and answer `prompt` from that page only. Returns the model's answer (not raw HTML), with a note when Copilot could not open the exact URL. Prefer the built-in `webfetch` when you need the page's exact text; use this when `webfetch` is blocked or fails, the page needs JavaScript, or you only need an answer from a large page without loading all of it. Not for localhost, private, or authenticated URLs. Each call uses one Copilot request.";

export const FETCH_TOOL_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    url: { type: 'string', description: 'Absolute http(s) URL to open.' },
    prompt: {
      type: 'string',
      description:
        'What to extract or answer from the page. Be specific; omit to get the main content back as faithfully as possible.',
    },
  },
  required: ['url'],
  additionalProperties: false,
} as const;

export const WEBSEARCH_TOOL_NAME = 'websearch';

export interface GateInput {
  /** Provider of the model serving this request. */
  readonly providerID: string;
  /** The `copilot` backend is the selected websearch backend. */
  readonly ownsWebsearch: boolean;
}

/**
 * Tool names to drop from a request's tool map: on a non-Copilot model, the
 * fetch tool and (when the Copilot backend serves it) the native `websearch`
 * tool, so other providers fall back to their own web tools.
 */
export function toolsToHide(
  config: Pick<OpencodeCopilotWebConfig, 'always' | 'providerID'>,
  input: GateInput,
): string[] {
  if (config.always || input.providerID === config.providerID) return [];
  return input.ownsWebsearch ? [FETCH_TOOL_NAME, WEBSEARCH_TOOL_NAME] : [FETCH_TOOL_NAME];
}
