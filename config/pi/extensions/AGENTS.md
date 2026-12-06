# Pi extensions

Conventions for the `.ts` extension shells in this folder, loaded via
[`../settings-baseline.json`](../settings-baseline.json). Only deltas from the root [AGENTS.md](../../../AGENTS.md); the
per-extension index is [README.md](./README.md).

## Commands

- `npm test` - vitest over the pure helpers in [`lib/node/pi/`](../../../lib/node/pi) and the command-surface specs in
  [`tests/config/pi/extensions/`](../../../tests/config/pi/extensions).
- `npm run tsc` - type-checks `lib/` and these `.ts` shells (`@earendil-works/*` resolves from `node_modules`), so
  extension type errors surface here, not only at runtime.
- `pi -p "<scenario>" --no-session` - headless smoke test; add `--model <provider/id>` to run a local small model. `-p`
  loads the latest code; in a live session run `/reload` after editing a `.ts`.
- Read the `pi-extension-authoring` skill before multi-turn (`pi --mode rpc`) or TUI (tmux) testing; TUI surfaces never
  render under `-p`. On Linux the `sandbox` extension blocks tmux's socket: ask the user to `/sandbox-disable` rather
  than setting `unixSockets.allowAll`, which relaxes socket isolation for the whole session.

## Key patterns

Quoted names below are sections of
[conventions](../../../.agents/skills/pi-extension-authoring/references/extension-conventions.md) to read first.

- **Layering.** Pi-coupled glue (`pi.on` handlers, commands, tool `execute` bodies, UI/state wiring) lives in
  `<name>.ts`. Extract pure logic to [`lib/node/pi/`](../../../lib/node/pi) with a vitest spec instead of testing it
  through the runtime; shared helpers that need a `@earendil-works/*` import go in
  [`lib/node/pi/ext/`](../../../lib/node/pi/ext). Check the reuse table in
  [`lib/node/pi/AGENTS.md`](../../../lib/node/pi/AGENTS.md) before writing a helper; extend the canonical one.
- **`.ts` + `.md` pair.** Every extension ships `<name>.md` (behaviour, env vars, rule shapes) beside `<name>.ts` (the
  source of truth at runtime), plus a row in [README.md](./README.md)'s index, all in lockstep.
- **Context reminders.** Emit dynamic state only through
  [`applyContextReminder`](../../../lib/node/pi/context-reminder.ts) with a unique stable ID, returning nothing when
  empty. Never hand-build a framed block or rebuild the system prompt or tool schemas for changing state; that breaks
  the prompt cache. Honor `contextRemindersEnabled(process.env)`. Diagnostics and cost warnings stay in local UI/logs,
  never the prompt; no paid smoke test without explicit approval and a hard dollar cap. Read
  [cache reminders](../../../.agents/skills/pi-extension-authoring/references/cache-reminders.md) before adding or
  changing a reminder producer or a final-context hook.
- **Large results.** Inline images and other large tool results re-bill whenever the body cache is invalidated; read
  "Large or persistent tool results" before emitting them.
- **Lifecycle.** An extension that mounts a UI surface (`ctx.ui.set*`), holds a timer, opens a watcher, or starts a
  child process registers `pi.on('session_shutdown', …)` to release it; `/reload` runs `session_shutdown` then
  `session_start`, so anything left running leaks across reloads. The handler is idempotent and never throws (a throw
  can wedge pi's exit), guards UI calls with `ctx.hasUI`, and drops captured `ctx` and session state. Read "Lifecycle"
  before adding one.
- **Config knobs.** Honor `PI_<NAME>_DISABLED=1` via [`envTruthy`](../../../lib/node/pi/parse-env.ts). Read
  "Configuration knobs" before adding an env var or `<ext>.json` config layer.
- **Paths.** Resolve pi state and config paths through [`pi-paths.ts`](../../../lib/node/pi/pi-paths.ts) or
  `ctx.sessionManager.getSessionDir()`; a raw `join(homedir(), '.pi', …)` or `join(cwd, '.pi', …)` ignores
  `PI_CODING_AGENT_DIR`. Read "Filesystem paths" before adding a store.
- **Slash commands.** Every `pi.registerCommand` handler prints status or a list on empty args when a sensible default
  exists (else USAGE), answers `help` / `--help` / `-h` / `?` via [`isHelpArg`](../../../lib/node/pi/commands/help.ts),
  and completes every token position through [`commands/complete.ts`](../../../lib/node/pi/commands/complete.ts). Read
  "Slash command conventions" before adding or changing one.
- **Security gates.** `bash-permissions.ts`, `filesystem.ts`, and `sandbox.ts` register a `tool_call`-only factory via
  [`registerSubagentInjection`](../../../lib/node/pi/subagent/extension-injection.ts) so subagents inherit the gate; new
  security-channel extensions do the same, others do not.
- **Subagent transcripts.** Every child `AgentSession` spawn passes a disk-backed `SessionManager`; in-memory sessions
  drop the transcript, breaking cost attribution and postmortems. Surface the helper's `Restart pi without --no-session`
  error instead of falling back. Read "Subagent session transcripts" before adding a spawn site.

## Boundaries

**Always**: pair every spawn site with `SessionManager.create(...)` via
[`resolveSubagentSessionDir`](../../../lib/node/pi/subagent/session-dir.ts); update the `README.md` index when
adding/removing an extension; update the matching `<name>.md` when behaviour changes.

**Ask first**: a spawn helper that bypasses `subagent/spawn.ts` / `subagent/session-dir.ts`; a new on-disk layout for
subagent transcripts; moving extension logic into `lib/node/pi/` (pure only; pi-importing helpers go in `ext/`).

**Never**: pass `SessionManager.inMemory(...)` to a spawn site (`PI_SUBAGENT_NO_PERSIST=1` in `subagent.ts` is the one
ephemeral opt-out); call provider embedding endpoints directly (route through `runOneShotAgent` so the user's model
selection stays the source of truth); leave pure logic without a vitest spec under
[`tests/lib/node/pi/`](../../../tests/lib/node/pi).

## References

- [`subagent/spawn.ts`](../../../lib/node/pi/subagent/spawn.ts) - `runOneShotAgent` plus its dependency-injected types.
- [`../session-usage.ts`](../session-usage.ts) - walker that proves transcripts landed on disk.
- [`../../../lib/AGENTS.md`](../../../lib/AGENTS.md) - pure-helper rules for the `lib/node/pi/` modules consumed here.
