/**
 * Tests for lib/node/opencode/copilot-web.ts.
 */

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test, vi } from 'vitest';

import {
  copilotUserUrl,
  discoverCopilotApiBase,
  endpointFromCredential,
  FETCH_TOOL_INPUT_SCHEMA,
  logCopilotWebFailure,
  pickCopilotWebModel,
  resolveCopilotWebConfig,
  resolveCopilotWebRoute,
  responsesModelIds,
  toolsToHide,
} from '../../../../lib/node/opencode/copilot-web.ts';
import { DEFAULT_COPILOT_WEB_MODEL, DEFAULT_TIMEOUT_MS } from '../../../../lib/node/pi/copilot-web.ts';

describe('resolveCopilotWebConfig', () => {
  test('defaults', () => {
    expect(resolveCopilotWebConfig(undefined, {})).toEqual({
      enabled: true,
      websearch: true,
      setDefault: true,
      fetchTool: true,
      model: DEFAULT_COPILOT_WEB_MODEL,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      integrationID: 'github-copilot',
      always: false,
      providerID: 'github-copilot',
      logFile: undefined,
    });
  });

  test('log file: XDG state dir, else ~/.local/state; "off" disables; an explicit path wins', () => {
    expect(resolveCopilotWebConfig(undefined, { HOME: '/h' }).logFile).toBe('/h/.local/state/opencode/copilot-web.log');
    expect(resolveCopilotWebConfig(undefined, { HOME: '/h', XDG_STATE_HOME: '/s' }).logFile).toBe(
      '/s/opencode/copilot-web.log',
    );
    expect(resolveCopilotWebConfig({ log: 'off' }, { HOME: '/h' }).logFile).toBeUndefined();
    expect(resolveCopilotWebConfig(undefined, { HOME: '/h', OPENCODE_COPILOT_WEB_LOG: '/x.log' }).logFile).toBe(
      '/x.log',
    );
  });

  test('env beats options beats defaults', () => {
    const config = resolveCopilotWebConfig(
      { model: 'gpt-6.1-terra', fetchTool: false, timeoutMs: 5000 },
      { OPENCODE_COPILOT_WEB_MODEL: 'gpt-5.6-luna', OPENCODE_COPILOT_WEB_SET_DEFAULT: '0' },
    );
    expect(config).toMatchObject({ model: 'gpt-5.6-luna', fetchTool: false, setDefault: false, timeoutMs: 5000 });
  });

  test('a zero timeout falls back to the default', () => {
    expect(resolveCopilotWebConfig({ timeoutMs: 0 }, {}).timeoutMs).toBe(DEFAULT_TIMEOUT_MS);
  });
});

describe('endpointFromCredential', () => {
  test('OAuth: uses the refresh token and metadata.apiEndpoint', () => {
    expect(
      endpointFromCredential({
        type: 'oauth',
        refresh: 'gho_refresh',
        access: 'gho_access',
        expires: 0,
        metadata: { apiEndpoint: 'https://api.business.githubcopilot.com' },
      }),
    ).toEqual({ token: 'gho_refresh', baseUrl: 'https://api.business.githubcopilot.com' });
  });

  test('OAuth: falls back to access, enterprise host, and the public default', () => {
    expect(
      endpointFromCredential({
        type: 'oauth',
        refresh: '',
        access: 'gho_a',
        metadata: { enterpriseUrl: 'acme.ghe.com' },
      }),
    ).toEqual({ token: 'gho_a', baseUrl: 'https://copilot-api.acme.ghe.com' });
    expect(endpointFromCredential({ type: 'oauth', refresh: 'gho_r' })).toEqual({
      token: 'gho_r',
      baseUrl: 'https://api.githubcopilot.com',
    });
  });

  test('a Copilot session token names its own host', () => {
    expect(endpointFromCredential({ type: 'key', key: 'tid=1;proxy-ep=proxy.individual.githubcopilot.com' })).toEqual({
      token: 'tid=1;proxy-ep=proxy.individual.githubcopilot.com',
      baseUrl: 'https://api.individual.githubcopilot.com',
    });
  });

  test('reports missing or unusable credentials', () => {
    const errorOf = (credential: unknown): string | undefined => {
      const r = endpointFromCredential(credential);
      return 'error' in r ? r.error : undefined;
    };
    expect(errorOf(undefined)).toMatch(/not connected/);
    expect(errorOf({ type: 'oauth', refresh: ' ', access: '' })).toMatch(/no token/);
    expect(errorOf({ type: 'key', key: '' })).toMatch(/empty/);
    expect(errorOf({ type: 'wellknown' })).toMatch(/Unsupported/);
  });
});

test('FETCH_TOOL_INPUT_SCHEMA requires only url', () => {
  expect(FETCH_TOOL_INPUT_SCHEMA.required).toEqual(['url']);
});

describe('copilotUserUrl', () => {
  test('targets api.github.com, or api.<host> for GitHub Enterprise', () => {
    expect(copilotUserUrl(undefined)).toBe('https://api.github.com/copilot_internal/user');
    expect(copilotUserUrl({ enterpriseUrl: 'https://acme.ghe.com/' })).toBe(
      'https://api.acme.ghe.com/copilot_internal/user',
    );
  });
});

describe('discoverCopilotApiBase', () => {
  const respond = (status: number, body: unknown): ReturnType<typeof vi.fn<typeof fetch>> =>
    vi.fn<typeof fetch>(async () => Promise.resolve(new Response(JSON.stringify(body), { status })));

  test('returns endpoints.api from copilot_internal/user, sending the token', async () => {
    const fetchImpl = respond(200, { endpoints: { api: 'https://api.enterprise.githubcopilot.com/' } });
    await expect(discoverCopilotApiBase('gho_t', undefined, { fetchImpl })).resolves.toBe(
      'https://api.enterprise.githubcopilot.com',
    );
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('https://api.github.com/copilot_internal/user');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer gho_t');
  });

  test('returns undefined on HTTP errors, missing endpoints, and network failures', async () => {
    await expect(discoverCopilotApiBase('t', undefined, { fetchImpl: respond(401, {}) })).resolves.toBeUndefined();
    await expect(discoverCopilotApiBase('t', undefined, { fetchImpl: respond(200, {}) })).resolves.toBeUndefined();
    const failing = vi.fn<typeof fetch>(async () => Promise.reject(new Error('offline')));
    await expect(discoverCopilotApiBase('t', undefined, { fetchImpl: failing })).resolves.toBeUndefined();
  });
});

const modelList = (...entries: Record<string, unknown>[]): { data: Record<string, unknown>[] } => ({ data: entries });

describe('responsesModelIds', () => {
  test('keeps Responses models that policy has not disabled', () => {
    const ids = responsesModelIds(
      modelList(
        { id: 'gpt-6-luna', supported_endpoints: ['/responses', 'ws:/responses'], policy: { state: 'enabled' } },
        { id: 'gpt-6-sol', supported_endpoints: ['/responses'] },
        { id: 'gpt-5.6-luna', supported_endpoints: ['/responses'], policy: { state: 'disabled' } },
        { id: 'claude-haiku-5.5', supported_endpoints: ['/v1/messages', '/chat/completions'] },
        { id: 'gpt-4o' },
      ),
    );
    expect([...(ids ?? [])]).toEqual(['gpt-6-luna', 'gpt-6-sol']);
  });

  test('is undefined for a non-list body', () => {
    expect(responsesModelIds(undefined)).toBeUndefined();
    expect(responsesModelIds({ error: 'x' })).toBeUndefined();
  });
});

describe('pickCopilotWebModel', () => {
  test('keeps the configured model when offered or when the list is unknown', () => {
    expect(pickCopilotWebModel('gpt-6-luna', new Set(['gpt-6-luna']))).toEqual({ model: 'gpt-6-luna' });
    expect(pickCopilotWebModel('custom', undefined)).toEqual({ model: 'custom' });
  });

  test('falls back in order, or explains how to configure one', () => {
    expect(pickCopilotWebModel('gpt-6-luna', new Set(['gpt-6-sol', 'gpt-5.6-luna']))).toEqual({
      model: 'gpt-5.6-luna',
    });
    expect(pickCopilotWebModel('gpt-6-luna', new Set(['claude']))).toMatchObject({
      error: expect.stringMatching(/not enabled for this account.*OPENCODE_COPILOT_WEB_MODEL/) as unknown,
    });
  });
});

describe('resolveCopilotWebRoute', () => {
  const oauth = {
    type: 'oauth',
    refresh: 'gho_t',
    metadata: { apiEndpoint: 'https://api.business.githubcopilot.com' },
  };
  const router = (routes: Record<string, { status: number; body: unknown }>): ReturnType<typeof vi.fn<typeof fetch>> =>
    vi.fn<typeof fetch>(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const hit = routes[url] ?? { status: 404, body: {} };
      return Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status }));
    });

  test('uses the live host and an offered model, ignoring stale metadata', async () => {
    const fetchImpl = router({
      'https://api.github.com/copilot_internal/user': {
        status: 200,
        body: { endpoints: { api: 'https://api.enterprise.githubcopilot.com' } },
      },
      'https://api.enterprise.githubcopilot.com/models': {
        status: 200,
        body: modelList({ id: 'gpt-6-sol', supported_endpoints: ['/responses'] }),
      },
    });
    await expect(resolveCopilotWebRoute(oauth, 'gpt-6-luna', { fetchImpl })).resolves.toEqual({
      endpoint: { token: oauth.refresh, baseUrl: 'https://api.enterprise.githubcopilot.com' },
      model: 'gpt-6-sol',
      complete: true,
    });
  });

  test('falls back to the stored host and configured model, marked incomplete', async () => {
    await expect(resolveCopilotWebRoute(oauth, 'gpt-6-luna', { fetchImpl: router({}) })).resolves.toEqual({
      endpoint: { token: oauth.refresh, baseUrl: 'https://api.business.githubcopilot.com' },
      model: 'gpt-6-luna',
      complete: false,
    });
  });

  test('a session token skips host discovery', async () => {
    const fetchImpl = router({});
    const result = await resolveCopilotWebRoute(
      { type: 'key', key: 'tid=1;proxy-ep=proxy.individual.githubcopilot.com' },
      'gpt-6-luna',
      { fetchImpl },
    );
    expect(result).toMatchObject({ endpoint: { baseUrl: 'https://api.individual.githubcopilot.com' } });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(['https://api.individual.githubcopilot.com/models']);
  });

  test('reports credential and model errors', async () => {
    await expect(resolveCopilotWebRoute(undefined, 'm', { fetchImpl: router({}) })).resolves.toMatchObject({
      error: expect.stringMatching(/not connected/) as unknown,
    });
    const fetchImpl = router({
      'https://api.github.com/copilot_internal/user': { status: 200, body: { endpoints: { api: 'https://h' } } },
      'https://h/models': { status: 200, body: modelList() },
    });
    await expect(resolveCopilotWebRoute(oauth, 'gpt-6-luna', { fetchImpl })).resolves.toMatchObject({
      error: expect.stringMatching(/not enabled/) as unknown,
    });
  });
});

describe('logCopilotWebFailure', () => {
  test('appends JSONL, rotates past the cap, and ignores a missing path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'copilot-web-log-'));
    const path = join(dir, 'nested', 'copilot-web.log');
    const now = new Date('2026-12-06T00:00:00Z');
    logCopilotWebFailure(path, { tool: 'websearch', message: 'HTTP 401', status: 401 }, now);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      ts: '2026-12-06T00:00:00.000Z',
      tool: 'websearch',
      message: 'HTTP 401',
      status: 401,
    });
    writeFileSync(path, 'x'.repeat(1024 * 1024 + 1));
    logCopilotWebFailure(path, { tool: 'copilot_web_fetch', message: 'boom' }, now);
    expect(readFileSync(`${path}.1`, 'utf8')).toHaveLength(1024 * 1024 + 1);
    expect(readFileSync(path, 'utf8')).toContain('"boom"');
    expect(() => logCopilotWebFailure(undefined, { tool: 't', message: 'm' })).not.toThrow();
  });
});

describe('toolsToHide', () => {
  const config = { always: false, providerID: 'github-copilot' };

  test('keeps everything on a Copilot model', () => {
    expect(toolsToHide(config, { providerID: 'github-copilot', ownsWebsearch: true })).toEqual([]);
  });

  test('hides fetch, and websearch only while the Copilot backend serves it', () => {
    expect(toolsToHide(config, { providerID: 'amazon-bedrock', ownsWebsearch: true })).toEqual([
      'copilot_web_fetch',
      'websearch',
    ]);
    expect(toolsToHide(config, { providerID: 'openai', ownsWebsearch: false })).toEqual(['copilot_web_fetch']);
  });

  test('always and a custom providerID override the gate', () => {
    expect(toolsToHide({ ...config, always: true }, { providerID: 'openai', ownsWebsearch: true })).toEqual([]);
    expect(
      toolsToHide({ always: false, providerID: 'copilot-work' }, { providerID: 'copilot-work', ownsWebsearch: true }),
    ).toEqual([]);
  });
});
