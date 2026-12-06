/**
 * Web search and web fetch through GitHub Copilot's model-native `web_search`
 * tool for opencode, the Copilot slice of the pi `native-web` extension
 * (config/pi/extensions/native-web.ts). See ./README.md.
 *
 * - Native `websearch` backend (`copilot`): opencode's built-in `websearch`
 *   tool runs a Copilot Responses call and gets `{url, title, content}`
 *   results back. Made the default when no backend is selected.
 * - `copilot_web_fetch` tool (direct, not codemode): Copilot opens one URL
 *   server-side and answers a prompt from it.
 * - Provider gating (`context` hook): requests on a non-Copilot model drop
 *   `copilot_web_fetch`, and `websearch` while the Copilot backend serves it.
 *
 * Credentials come from opencode's GitHub Copilot integration. Logic lives in
 * lib/node/opencode/copilot-web.ts and lib/node/pi/copilot-web.ts.
 */

import { Plugin } from '@opencode/plugin';

import {
  COPILOT_WEBSEARCH_PROVIDER_ID,
  type CopilotWebRoute,
  endpointFromCredential,
  FETCH_TOOL_DESCRIPTION,
  FETCH_TOOL_INPUT_SCHEMA,
  FETCH_TOOL_NAME,
  logCopilotWebFailure,
  resolveCopilotWebConfig,
  resolveCopilotWebRoute,
  toolsToHide,
  WEBSEARCH_TOOL_NAME,
} from '../../../../lib/node/opencode/copilot-web.ts';
import {
  buildFetchRequest,
  buildSearchRequest,
  CopilotHttpError,
  formatFetch,
  parseResponsesBody,
  postCopilotResponses,
  toSearchResults,
  validateFetchInput,
  validateSearchInput,
} from '../../../../lib/node/pi/copilot-web.ts';

export default Plugin.define({
  id: 'dotfiles.copilot-web',
  async setup(ctx) {
    const config = resolveCopilotWebConfig(ctx.options, process.env);
    if (!config.enabled) return;

    const routes = new Map<string, Promise<CopilotWebRoute>>();
    const route = async (signal?: AbortSignal): Promise<CopilotWebRoute> => {
      const connection = await ctx.integration.connection.active(config.integrationID);
      const credential = connection ? await ctx.integration.connection.resolve(connection) : undefined;
      const resolved = endpointFromCredential(credential);
      if ('error' in resolved) throw new Error(resolved.error);
      const key = resolved.token;
      let cached = routes.get(key);
      if (!cached) {
        cached = resolveCopilotWebRoute(credential, config.model, { signal }).then((result) => {
          if ('error' in result) throw new Error(result.error);
          return result;
        });
        routes.set(key, cached);
        cached.then(
          (result) => {
            if (!result.complete) routes.delete(key);
          },
          () => routes.delete(key),
        );
      }
      return cached;
    };

    /** POST through the resolved route; on a 401, re-resolve (the account may have moved hosts) and retry once. */
    const post = async (
      seen: { route?: CopilotWebRoute },
      body: (model: string) => Record<string, unknown>,
      signal: AbortSignal | undefined,
    ): Promise<unknown> => {
      const send = async (): Promise<unknown> => {
        seen.route = await route(signal);
        return postCopilotResponses(seen.route.endpoint, body(seen.route.model), {
          signal,
          timeoutMs: config.timeoutMs,
        });
      };
      try {
        return await send();
      } catch (error) {
        if (!(error instanceof CopilotHttpError) || error.status !== 401) throw error;
        routes.clear();
        return send();
      }
    };

    /** Run a tool body, logging the real failure reason before rethrowing it. */
    const logged = async <T>(
      tool: string,
      signal: AbortSignal | undefined,
      run: (seen: { route?: CopilotWebRoute }) => Promise<T>,
    ): Promise<T> => {
      const seen: { route?: CopilotWebRoute } = {};
      try {
        return await run(seen);
      } catch (error) {
        if (!signal?.aborted) {
          logCopilotWebFailure(config.logFile, {
            tool,
            message: error instanceof Error ? error.message : String(error),
            ...(error instanceof CopilotHttpError ? { status: error.status } : {}),
            ...(seen.route ? { model: seen.route.model, host: seen.route.endpoint.baseUrl } : {}),
          });
        }
        throw error;
      }
    };

    let ownsWebsearch = false;
    if (config.websearch) {
      await ctx.websearch.transform((editor) => {
        editor.add({
          id: COPILOT_WEBSEARCH_PROVIDER_ID,
          name: 'GitHub Copilot',
          execute: async (input, { signal }) =>
            logged(WEBSEARCH_TOOL_NAME, signal, async (seen) => {
              const search = validateSearchInput(input);
              if (!search.ok) throw new Error(search.error);
              const response = await post(seen, (model) => buildSearchRequest(model, search.value, 'results'), signal);
              return toSearchResults(parseResponsesBody(response));
            }),
        });
        if (config.setDefault && editor.default.get() === undefined) {
          editor.default.set(COPILOT_WEBSEARCH_PROVIDER_ID);
        }
        ownsWebsearch = editor.default.get() === COPILOT_WEBSEARCH_PROVIDER_ID;
      });
    }

    await ctx.session.hook('context', (event) => {
      for (const name of toolsToHide(config, { providerID: event.model.providerID, ownsWebsearch })) {
        delete event.tools[name];
      }
    });

    if (config.fetchTool) {
      await ctx.tool.transform((editor) => {
        editor.add({
          name: FETCH_TOOL_NAME,
          description: FETCH_TOOL_DESCRIPTION,
          input: FETCH_TOOL_INPUT_SCHEMA,
          options: { codemode: false },
          execute: async (input, context) =>
            logged(FETCH_TOOL_NAME, context.signal, async (seen) => {
              const fetchInput = validateFetchInput(input);
              if (!fetchInput.ok) throw new Error(fetchInput.error);
              const response = await post(seen, (model) => buildFetchRequest(model, fetchInput.value), context.signal);
              return { content: formatFetch(parseResponsesBody(response), fetchInput.value.url) };
            }),
        });
      });
    }
  },
});
