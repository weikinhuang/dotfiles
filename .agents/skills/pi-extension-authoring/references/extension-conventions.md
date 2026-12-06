# Pi extension conventions

Detailed conventions for extensions under [`config/pi/extensions/`](../../../../config/pi/extensions/), moved out of
that folder's `AGENTS.md` to keep the always-loaded file small. Read the section that matches the task.

## Contents

- [Configuration knobs](#configuration-knobs)
- [Slash command conventions](#slash-command-conventions)
- [Subagent session transcripts](#subagent-session-transcripts)
- [Large or persistent tool results](#large-or-persistent-tool-results)
- [Lifecycle](#lifecycle)
- [Filesystem paths](#filesystem-paths)
- [Security gates in subagent sessions](#security-gates-in-subagent-sessions)

## Configuration knobs

Two-level disable convention, both checked with the canonical [`envTruthy`](../../../../lib/node/pi/parse-env.ts)
helper -- never roll your own truthiness parse.

- **Extension-level disable:** `PI_<NAME>_DISABLED=1` skips the whole extension. Guard at the top of the factory, after
  imports, so nothing registers:

  ```text
  if (envTruthy(process.env.PI_<NAME>_DISABLED)) return;
  ```

  `<NAME>` is the extension's screaming-snake name (`PI_QUESTIONNAIRE_DISABLED`, `PI_LLAMA_THINKING_BUDGET_DISABLED`).
  Every extension exposes this.

- **Aspect-level disable:** `PI_<NAME>_DISABLE_<ASPECT>=1` turns off one feature (autoinjection, a guardrail, a prompt
  surface) while the rest of the extension still loads. Reach for this only when a single extension owns more than one
  independently-toggleable behaviour. Existing anchors: `PI_BG_BASH_DISABLE_AUTOINJECT`, `PI_MEMORY_DISABLE_AUTOINJECT`,
  `PI_SCRATCHPAD_DISABLE_AUTOINJECT`, `PI_TODO_DISABLE_AUTOINJECT`, `PI_TODO_DISABLE_GUARDRAIL`,
  `PI_STATUSLINE_DISABLE_GIT_PROMPT`, `PI_STATUSLINE_DISABLE_HYPERLINKS`.

Verbose-output env vars name the volume, not the word "verbose" -- pick one term per channel:

- `_TRACE`: structured per-event log (every hook invocation, every tool result, often to a file path). High volume.
- `_DEBUG`: human-readable diagnostic output (one notify per detection / decision). Low-to-medium volume.

An extension may carry both with the meanings above (`PI_APPLY_PATCH_DEBUG` + `PI_APPLY_PATCH_TRACE`). There is no third
"verbose" term -- those two names cover every channel.

**Config-file layering for tool-param defaults.** Where a tool param is really a user _preference_ (not per-call data),
expose it as a `<ext>.json` config layer in addition to / instead of an env knob. Put the pure coerce + merge + a
`load<Ext>Config(cwd)` under `lib/node/pi/<ext>/config.ts` (mirror
[`comfyui/config.ts`](../../../../lib/node/pi/comfyui/config.ts)), read paths via
[`piAgentPath` / `piProjectPath`](../../../../lib/node/pi/pi-paths.ts), and have the shell only do
`params.X ?? config.X`. When an extension has BOTH env knobs and a config file, the resolution order is:

```text
per-call param  >  project config (<cwd>/.pi/<ext>.json)  >  user config (<piAgentDir>/<ext>.json)  >  env knob  >  built-in default
```

Env sits below the config files so a committed project config wins over a stray shell export. Extensions with this
layering today: `comfyui`, `bg_bash`, `subagent`, `deep-research`. Tool params that are per-call _data_ (text, ids,
actions, prompts -- `apply-patch`, `scratchpad`, `todo`, `memory`, `questionnaire`, `scheduled-prompts`, `wasm-compute`)
get NO config layer.

## Slash command conventions

Three cross-cutting rules for every `pi.registerCommand` handler.

**Empty-arg behaviour.** Pick one of two conventions, in priority order:

1. **Show status / list when a sensible default exists.** A bare `/<cmd>` prints the thing the user most likely wants to
   see. Anchors: `/memory`, `/scratchpad`, `/preset`, `/persona`, `/agents`, `/sandbox`, `/hooks`, `/filesystem`,
   `/todos`, `/avatar`, `/context` all list or show status with no args.
2. **Show USAGE when there is no sensible default.** A command whose whole job is to take an argument (add a rule,
   schedule a prompt) prints its USAGE string on empty args instead of erroring. Anchors: `/btw`, `/schedule`,
   `/bash-allow`, `/bash-deny`, `/sandbox-allow`, `/sandbox-deny`, `/sandbox-allow-write`.

**`--help` requirement.** Every command MUST respond to `help` / `--help` / `-h` / `?` by printing its USAGE string.
Guard the top of the handler with the shared [`isHelpArg`](../../../../lib/node/pi/commands/help.ts) helper:

```ts
import { isHelpArg } from '../../../lib/node/pi/commands/help.ts';

handler: async (args, ctx) => {
  if (isHelpArg(args)) {
    ctx.ui.notify(USAGE, 'info');
    return;
  }
  // …existing logic…
};
```

The USAGE string is a `const` exported from a sibling pure module (`lib/node/pi/<ext>/usage.ts`, pattern:
[`BTW_USAGE`](../../../../lib/node/pi/btw/user-message.ts)) so the handler, the `--help` path, and the empty-arg path
that falls under convention 2 all share one source of truth -- never inline the same usage text twice.

**Argument completion at every level.** Any command that takes a subverb or a positional argument MUST register
`getArgumentCompletions` that completes at **every** token position -- the first subverb AND each subverb's argument
(ids, names, scopes). A command that completes only the first verb (or not at all) is incomplete. Build the completion
over the shared helpers in [`lib/node/pi/commands/complete.ts`](../../../../lib/node/pi/commands/complete.ts) rather
than hand-rolling the split-and-branch skeleton:

- **Subverb commands** (`/<cmd> <verb> [arg]`) use `completeSubverbs(prefix, spec)`. The `spec` maps each verb to a
  `description` plus an optional `args` -- either a static `string[]` or a `(tail) => candidates` resolver that reads
  live state (registry job ids, persona names, run slugs on disk). Terminal verbs omit `args`.
- **Positional commands** (`/<cmd> <value>`) use `completePositional(prefix, resolve)`, where `resolve` returns the
  candidate values (e.g. recently-blocked domains, recently-denied bash commands).

```ts
import { completeSubverbs } from '../../../lib/node/pi/commands/complete.ts';

getArgumentCompletions: (prefix) =>
  completeSubverbs(prefix, {
    list: { description: 'List jobs' },                       // terminal verb
    logs: { description: 'Show a job log', args: () => registry.jobs.map((j) => ({ label: j.id })) },
  }),
```

**Critical mechanic:** pi replaces the **entire** argument string with the chosen completion's `value`, so a
deeper-level `value` must carry the full verb prefix (`logs <id>`, not `<id>`) or the verb is dropped from the submitted
line. The shared helpers enforce this centrally -- a resolver returns only the bare candidate (`{ label }`) and the
helper synthesizes `<verb> <candidate>` -- so always route through them instead of constructing the `value` yourself.
Reference: [`scheduled-prompts.ts`](../../../../config/pi/extensions/scheduled-prompts.ts) (`/schedules`) is the
canonical hand-written model the helpers were extracted from. Return `null` (not `[]`) when nothing matches. Completions
that depend on `ctx.cwd` snapshot it on `session_start` (completions receive no `ctx`); see
[`deep-research.ts`](../../../../config/pi/extensions/deep-research.ts)'s `lastCwd` for `--resume`.

A pure spec like this is also testable without the pi runtime: mirror the exact spec object in the extension's
command-surface spec under [`tests/config/pi/extensions/`](../../../../tests/config/pi/extensions) and assert level-1
completion plus at least one level-2 resolver (including that the returned `value` carries the verb prefix).

> Editor note: pi-tui pops the argument menu when you type the first character of an argument, not from a bare Tab at an
> empty argument slot (Tab there does file completion). That is an upstream editor behaviour, not a defect in the
> command -- registering full-depth completions is still required so the menu is correct once it fires.

## Subagent session transcripts

Every extension that spawns a child `AgentSession` - through `runOneShotAgent`
([`lib/node/pi/subagent/spawn.ts`](../../../../lib/node/pi/subagent/spawn.ts)), `createAgentSession`, or any future
helper - **must** pass an explicit disk-backed `SessionManager`. Never accept the runOneShotAgent default
(`SessionManager.inMemory(cwd)`) and never call `SessionManager.inMemory(...)` from a spawn site. In-memory sessions
drop the child's transcript at exit, which breaks cost attribution
([`session-usage.ts`](../../../../config/pi/session-usage.ts), `dotenv/bin/ai-tool-usage`) and leaves no trace for a
postmortem.

**How to apply.** Resolve the directory through the shared helper, then wrap with the runtime
`SessionManager.create(...)`:

```ts
import { resolveSubagentSessionDir } from '../../../lib/node/pi/subagent/session-dir.ts';

await runOneShotAgent({
  // …
  sessionManager: SessionManager.create(
    ctx.cwd,
    resolveSubagentSessionDir({
      parentSessionManager: ctx.sessionManager,
      extensionLabel: 'my-extension',
    }),
  ),
});
```

The helper throws (with a `Restart pi without --no-session` message) when the parent session has no id or no dir -
surface that to the user instead of falling back to in-memory. Pi's `subagent.ts` is the one explicit opt-out, gated
behind `PI_SUBAGENT_NO_PERSIST=1` for the rare ephemeral-debug-run case.

**Layout** (mirrors Claude Code's `~/.claude/projects/<cwd-slug>/<parentSid>/subagents/agent-<aid>.jsonl`):

```text
<parentSessionDir>/<parentSid>/subagents/<timestamp>_<childSid>.jsonl
```

The path-order convention is enforced by [`subagent/session-dir.ts`](../../../../lib/node/pi/subagent/session-dir.ts)
(for runOneShotAgent spawns) and [`subagent/session-paths.ts`](../../../../lib/node/pi/subagent/session-paths.ts) (for
the `subagent` extension's worktree-anchored variant). Both are walked by
[`session-usage.ts`](../../../../config/pi/session-usage.ts)'s `subagentDirFor`. If you change the layout, update all
three modules + the bats fixture in
[`tests/config/pi/session-usage.bats`](../../../../tests/config/pi/session-usage.bats) in lockstep.

## Large or persistent tool results

Unlike small state blocks, some extensions emit tool results that carry **large payloads that persist in the
conversation** - above all inline images (`generate_image` results, a `read` on a PNG). pi caches the system prompt and
each on its own `cache_control` breakpoint, but caches **conversation history with a single breakpoint on the last
message** (`packages/ai/src/api/anthropic-messages.ts`). So whenever that body cache is invalidated - the 5-min TTL
lapsing across a long session (`cacheRead=0`, full re-write), or per-turn `context`-hook churn collapsing the read back
to the static system+tools prefix - the **entire body re-writes at the 1.25x cache-write rate**, re-billing every image
in it. On an expensive model a body that is mostly images turns a few turns into tens of dollars (two real comfyui dev
sessions hit $50 and $88; the body was 79-95% inline images).

If your extension emits large/persistent results, give the model (and yourself) escape hatches so the body stays small:

- An **ephemeral / collapse** path that strips the heavy block from every outgoing provider payload (it never reaches
  the model; the TUI still shows it once). Anchor: comfyui `ephemeral` -> `addCollapse` +
  [`context-edit/apply.ts`](../../../../lib/node/pi/context-edit/apply.ts).
- Route "does this look right?" inspection through a **cheap isolated subagent** (`tools: [read]`, `model: inherit`
  resolving to a small vision model) so the image cost lands off the expensive parent. Anchor: `comfyui-critic`.
- **Downscale the model-facing copy** (comfyui `previewMaxDimension`); a plain `read` already caps at 2000x2000 / 4.5MB
  but then **persists with no auto-evict** (only `drop_image` / `/context-collapse` removes it).

See the project memory `image-context-cost-discipline-for-comfyui-opus-sessions` for the operational usage rules. Note
the dynamic `generate_image` schema is **not** a cache problem: tool defs are built once at load and cached on their own
breakpoint.

## Lifecycle

Any extension that **mounts a UI surface** (`ctx.ui.setHeader` / `setFooter` / `setWidget` / `setStatus` /
`setEditorComponent`), **holds a timer** (`setInterval` / `setTimeout`), **opens a watcher** (`fs.watch` / a websocket /
an event subscription), or **starts a child process** registers a `pi.on('session_shutdown', …)` handler that releases
that resource. `/reload` routes through `session_shutdown` → `session_start`, so anything left mounted or ticking after
shutdown leaks across the reload (a stale widget claiming a status slot, a spinner interval bound to a replaced `ctx`, a
child still draining stdout). The shutdown handler is the only teardown hook that fires on both `/reload` and a real
session end.

Rules for the handler:

- **Idempotent and never-throwing.** Wrap each risky release in its own `try/catch`; a shutdown handler that throws can
  wedge pi's exit. Clearing a UI slot you never mounted is a safe no-op, so unconditional `setStatus(key, undefined)` /
  `setWidget(key, undefined)` is fine.
- **Guard UI calls with `ctx.hasUI`.** In print / RPC / `--no-session` modes there is no UI to release.
- **Drop captured `ctx` and session-scoped state** (caches, registries, the last-seen `ctx.ui` ref) so the next
  `session_start` rebuilds from scratch instead of reusing a stale closure.
- **Don't add a handler for pure module-level constants or prompt addenda.** A `Map`/`Set` that is recomputed per call,
  a static prompt string, or a per-call config load holds no durable resource - a shutdown handler there only bloats the
  file without preventing a leak.

Reference implementations: [`bg-bash.ts`](../../../../config/pi/extensions/bg-bash.ts) (SIGTERM every live child with a
grace window), [`subagent.ts`](../../../../config/pi/extensions/subagent.ts) (abort + drain background children, cancel
linger timers), [`avatar.ts`](../../../../config/pi/extensions/avatar.ts) /
[`waveform-indicator.ts`](../../../../config/pi/extensions/waveform-indicator.ts) (unmount widget + clear animation
timers + reset state), and [`scheduled-prompts.ts`](../../../../config/pi/extensions/scheduled-prompts.ts) (clear the
pending timer, keeping session schedules across a `reload` but dropping them on a real end).

## Filesystem paths

Never build a pi state/config path with a raw `join(homedir(), '.pi', 'agent', …)` or `join(cwd, '.pi', …)`. Those two
literals silently ignore `PI_CODING_AGENT_DIR` and drift from every other store. Use the pure helpers in
[`pi-paths.ts`](../../../../lib/node/pi/pi-paths.ts) so path resolution stays consistent and honors the agent-dir
override:

- **User-scope (agent dir).** `piAgentPath(...segments)` for a file/dir under the agent dir; `piAgentDir(env?, home?)`
  when you need the dir itself (both honor `PI_CODING_AGENT_DIR`, falling back to `~/.pi/agent`). For a config reader
  that injects `home` for tests, use `piAgentDir(process.env, home)` - test injection still works when the env is unset.
- **Project-scope.** `piProjectPath(cwd, ...segments)` for `<cwd>/.pi/<...>`; `piProjectDir(cwd)` for the `<cwd>/.pi`
  dir. These move with the repo folder (no slug), so they are already rename-safe.
- **Session/cwd-slug bucketing.** `cwdSlug(cwd)` is the canonical pi session-dir slug; `slugFromEnv(envValue, cwd)` is
  the shared "env override, else cwd slug" resolver every slug-keyed store uses (`PI_MEMORY_PROJECT_SLUG`,
  `PI_SUBAGENT_SESSION_SLUG`, …) so the rename-safety override contract stays uniform.
- **The effective session dir.** Prefer `ctx.sessionManager.getSessionDir()` at runtime over recomputing it - it already
  encodes the slug (or the verbatim `--session-dir`), so anything anchored on it follows `--session-dir` for free (base
  moves, layout stays). Anchor: `subagent`'s child-transcript tree.

## Security gates in subagent sessions

Security-gate extensions (`bash-permissions.ts`, `filesystem.ts`, `sandbox.ts`) register a hook-only factory via
[`registerSubagentInjection`](../../../../lib/node/pi/subagent/extension-injection.ts) on extension load, so spawned
subagent sessions (`runOneShotAgent`, the `subagent` extension's inline `DefaultResourceLoader`) automatically apply the
parent's `tool_call` gate to child bash / read / write / edit calls. The factory mounts only the `tool_call` handler -
no slash commands, no statusline glue. New security-channel extensions follow the same pattern; non-security extensions
do not.
