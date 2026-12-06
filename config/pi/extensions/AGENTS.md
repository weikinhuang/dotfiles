# Pi extensions

Conventions for extensions under [`../extensions/`](../extensions/) - the `.ts` extension shells loaded via
[`../settings-baseline.json`](../settings-baseline.json). See [README.md](./README.md) for the per-extension index and
root [AGENTS.md](../../../AGENTS.md) for repo-wide rules; this file documents only what is different in this directory.

## Commands

- `npm test` - vitest covers the pure helpers under [`../../../lib/node/pi/`](../../../lib/node/pi) plus the extension
  command-surface specs under [`../../../tests/config/pi/extensions/`](../../../tests/config/pi/extensions).
- `npm run tsc` - type-checks the whole lib surface **and** the extension `.ts` shells (`tsconfig.json` includes
  `config/pi/extensions/**` and `lib/node/pi/ext/**`; `@earendil-works/*` resolves from `node_modules`), so extension
  type errors surface at `tsc` time, not only at runtime.
- `pi -p "<scenario>" --no-session` - smoke-test actual extension behaviour headless. Add `--model <provider/id>` to run
  against a local small/weak model (the harder tool-call-precision case); omit it to use the current model. Headless
  `-p` loads the latest code on launch; in a live session run `/reload` after editing a `.ts`. See the
  `pi-extension-authoring` skill for the positive / negative / idempotency scenarios to exercise.
- Multi-turn headless: drive one long-lived `pi --mode rpc` process (feed JSONL `prompt` commands via a `bg_bash`
  `interactiveStdin` job; watch for the `agent_end` event per turn) - it keeps context in-process and uses pipes (no
  socket, so the sandbox is a non-issue). For shell scripts, respawn `pi --session-dir <tmp> --session-id <id> -p "..."`
  instead (resumes the persisted session each call; can't combine with `--no-session`). Full recipes in the skill.
- TUI surfaces (statusline, widgets, avatar, keybindings) never render under `-p`: drive them in a detached tmux pane
  via `tmux -S <sock> new-session -d "pi ..."` + `send-keys` / `capture-pane`. On Linux the `sandbox` extension blocks
  tmux's socket, so ask the user to `/sandbox-disable` for the session first (do **not** set `unixSockets.allowAll`).
  Full recipe in the `pi-extension-authoring` skill.

## Key patterns

### Pi-coupled glue lives here; pure helpers in `lib/node/pi/`; shared pi-importing helpers in `lib/node/pi/ext/`

An extension's own pi-coupled glue - its `pi.on(…)` handlers, command registration, tool `execute` bodies, UI/state
wiring - lives in `<name>.ts` here. Pure logic (reducers, parsers, path resolvers, formatters) belongs in
[`../../../lib/node/pi/`](../../../lib/node/pi) so it can be unit-tested with vitest and type-checked under the root
`tsconfig.json`. When an extension grows a chunk of pure logic, **extract it** rather than testing it indirectly through
the runtime.

Code that imports `@earendil-works/*` (pi-tui widgets, `pi-coding-agent` dialog flows) but is **shared across
extensions** - or extracted purely to shrink an oversized `.ts` so smaller models can work on it - goes in
[`../../../lib/node/pi/ext/`](../../../lib/node/pi/ext) instead, with its spec under
[`../../../tests/lib/node/pi/ext/`](../../../tests/lib/node/pi/ext). `ext/` is type-checked by the root `tsconfig.json`
and runs under the same relaxed oxlint override as this tree. Reach for it only when the helper genuinely needs a pi
import; anything that can stay pure belongs in `lib/node/pi/`. Anchors:
[`multi-select-list.ts`](../../../lib/node/pi/ext/multi-select-list.ts),
[`drop-confirm.ts`](../../../lib/node/pi/ext/drop-confirm.ts).

Before writing a helper in an extension shell, check the **"Reuse the shared helpers - don't re-roll"** table in
[`../../../lib/node/pi/AGENTS.md`](../../../lib/node/pi/AGENTS.md): message-to-text extraction (`message-text.ts`),
`truncate` (`shared.ts`), `createGlobalSlot` (`global-slot.ts`), `parseFencedFrontmatter`
(`shared/strict-frontmatter.ts`), env parsing (`parse-env.ts`), pi paths (`pi-paths.ts`), and the `ext/` glue helpers
(`piCreateAgentSession`, `getToolCallPathInput`, `deliverDeferredNudge`, `context-edit-runtime`) already exist - extend
the canonical helper rather than forking a copy.

### `<name>.ts` + `<name>.md` pair

Every extension ships with a deep doc next to it (`bg-bash.ts` ↔ `bg-bash.md`, `deep-research.ts` ↔ `deep-research.md`).
The `.md` is the long-form reference for behaviour, env vars, and rule shapes; the `.ts` is the source of truth for
runtime behaviour. New extensions add both files **and** a row in [README.md](./README.md)'s index table in lockstep.

### Cache-safe reminder delivery

Dynamic state belongs in standalone blocks emitted by
[`applyContextReminder`](../../../lib/node/pi/context-reminder.ts), with a unique stable ID per producer. Return nothing
when empty. The emitter marks its block (`cacheReminderBlock`); the coordinator captures and strips only marked blocks,
so identical framed text a user typed or a tool returned stays in the conversation. Never hand-build a framed block.
Keep side effects in `before_agent_start`; never rebuild the leading system prompt or tool schemas for changing
todo/job/note state. The memory index follows the same snapshot path, not a system addendum. Because every captured
snapshot stays in history, a large, slow-changing block should be sent in full once and then as a delta acknowledged via
`cache-reminders:captured` (anchor: [`memory/delivery.ts`](../../../lib/node/pi/memory/delivery.ts)).

The emitter alone is **not cache-safe**: even a static body disappears from an older message on the next call.
[`cache-reminders`](./cache-reminders.md) is default-on and finalizes all producers in `context_with_system`, capturing
the composed bytes once per run, sorting IDs, and projecting a distinct anchored snapshot instead of rewriting user/tool
content. Snapshot data is persisted on the selected branch; earlier snapshots remain byte-identical until compaction.
Tool results communicate changes within the run. New user runs, resume/tree navigation, and successful compaction
refresh state; do not refresh after each tool call. Other final-context hooks must preserve these historical items.
Producers must honor the shared `contextRemindersEnabled(process.env)` gate: `PI_CACHE_REMINDERS_DISABLED=1` suppresses
auto-reminders, never restores legacy delivery. When loading a producer explicitly, also load the coordinator; bypassing
the normal extension stack is not a supported reminder transport.

Use the existing consumer reducers/disk stores for state recovery; do not replace them with a transient closure.
Background terminal completions need persisted acknowledgement and must not appear in every new snapshot. Keep truly
static persona/preset/avatar addenda in the system prompt. Intentional scene folds, context reduction, and prompt/tool
changes may still invalidate a prefix; this coordinator does not redesign those features.

Diagnostics and usage warnings belong only in local UI/logs. Use [`cache-breakpoint`](./cache-breakpoint.md) for
content-free tracing and documented native key handling, and [`cost-guard`](./cost-guard.md) for local warnings. Never
inject warning state into the prompt. Do not add guessed provider fields or run a paid smoke test without explicit
approval and a hard dollar cap.

### Large/persistent tool results (images) are a conversation-body cost trap

Inline images and other large results persist in the conversation and re-bill at the cache-write rate whenever the body
cache is invalidated. An extension that emits them needs escape hatches (ephemeral collapse, a cheap critic subagent, a
downscaled model-facing copy); see
[extension conventions](../../../.agents/skills/pi-extension-authoring/references/extension-conventions.md#large-or-persistent-tool-results).

### Lifecycle

Any extension that **mounts a UI surface** (`ctx.ui.setHeader` / `setFooter` / `setWidget` / `setStatus` /
`setEditorComponent`), **holds a timer** (`setInterval` / `setTimeout`), **opens a watcher** (`fs.watch` / a websocket /
an event subscription), or **starts a child process** MUST register a `pi.on('session_shutdown', …)` handler that
releases that resource. `/reload` routes through `session_shutdown` → `session_start`, so anything left mounted or
ticking after shutdown leaks across the reload (a stale widget claiming a status slot, a spinner interval bound to a
replaced `ctx`, a child still draining stdout). The shutdown handler is the only teardown hook that fires on both
`/reload` and a real session end.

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

Reference implementations: [`bg-bash.ts`](./bg-bash.ts) (SIGTERM every live child with a grace window),
[`subagent.ts`](./subagent.ts) (abort + drain background children, cancel linger timers), [`avatar.ts`](./avatar.ts) /
[`waveform-indicator.ts`](./waveform-indicator.ts) (unmount widget + clear animation timers + reset state), and
[`scheduled-prompts.ts`](./scheduled-prompts.ts) (clear the pending timer, keeping session schedules across a `reload`
but dropping them on a real end).

### Configuration knobs

Every extension honors `PI_<NAME>_DISABLED=1`, parsed with [`envTruthy`](../../../lib/node/pi/parse-env.ts). Aspect
toggles use `PI_<NAME>_DISABLE_<ASPECT>`, verbose output uses `_TRACE` or `_DEBUG`, and user-preference tool params get
a `<ext>.json` config layer. Read
[extension conventions](../../../.agents/skills/pi-extension-authoring/references/extension-conventions.md#configuration-knobs)
before adding a knob.

### Filesystem paths: resolve through `pi-paths.ts`, never hand-roll

Never build a pi state/config path with a raw `join(homedir(), '.pi', 'agent', …)` or `join(cwd, '.pi', …)`. Those two
literals silently ignore `PI_CODING_AGENT_DIR` and drift from every other store. Use the pure helpers in
[`pi-paths.ts`](../../../lib/node/pi/pi-paths.ts) so path resolution stays consistent and honors the agent-dir override:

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

### Slash command conventions

Every `pi.registerCommand` handler prints status or a list on empty args when a sensible default exists (else its USAGE
string), answers `help` / `--help` / `-h` / `?` with USAGE via [`isHelpArg`](../../../lib/node/pi/commands/help.ts), and
registers `getArgumentCompletions` at every token position through
[`commands/complete.ts`](../../../lib/node/pi/commands/complete.ts). Read
[extension conventions](../../../.agents/skills/pi-extension-authoring/references/extension-conventions.md#slash-command-conventions)
before adding or changing a command.

### Security gates auto-inject into subagent sessions

Security-gate extensions (`bash-permissions.ts`, `filesystem.ts`, `sandbox.ts`) register a hook-only factory via
[`registerSubagentInjection`](../../../lib/node/pi/subagent/extension-injection.ts) on extension load, so spawned
subagent sessions (`runOneShotAgent`, the `subagent` extension's inline `DefaultResourceLoader`) automatically apply the
parent's `tool_call` gate to child bash / read / write / edit calls. The factory mounts ONLY the `tool_call` handler -
no slash commands, no statusline glue. New security-channel extensions follow the same pattern; non-security extensions
do not.

### Subagent spawns MUST persist their session transcript to disk

Every extension that spawns a child `AgentSession` - through `runOneShotAgent`
([`../../../lib/node/pi/subagent/spawn.ts`](../../../lib/node/pi/subagent/spawn.ts)), `createAgentSession`, or any
future helper - **must** pass an explicit disk-backed `SessionManager`. Never accept the runOneShotAgent default
(`SessionManager.inMemory(cwd)`) and never call `SessionManager.inMemory(...)` from a spawn site. In-memory sessions
drop the child's transcript at exit, which breaks cost attribution ([`../session-usage.ts`](../session-usage.ts),
`dotenv/bin/ai-tool-usage`) and leaves no trace for a postmortem.

The helper throws (with a `Restart pi without --no-session` message) when the parent session has no id or no dir -
surface that to the user instead of falling back to in-memory. Pi's `subagent.ts` is the one explicit opt-out, gated
behind `PI_SUBAGENT_NO_PERSIST=1` for the rare ephemeral-debug-run case. The `SessionManager.create(...)` recipe and the
on-disk layout are in
[extension conventions](../../../.agents/skills/pi-extension-authoring/references/extension-conventions.md#subagent-session-transcripts);
a layout change updates `subagent/session-dir.ts`, `subagent/session-paths.ts`, `session-usage.ts`, and the bats fixture
in lockstep.

### No direct embedding-API calls

Extensions stay model-agnostic. Don't call OpenAI / Anthropic / etc. embedding endpoints directly - route through
`runOneShotAgent` with the configured model so the user's provider+model selection is the single source of truth.

## Boundaries

**Always**: pair every spawn site with a disk-backed `SessionManager.create(...)` via
[`resolveSubagentSessionDir`](../../../lib/node/pi/subagent/session-dir.ts); update the `README.md` index when
adding/removing an extension; add or update the matching deep doc (`<name>.md`) when behaviour changes.

**Ask first**: introducing a new spawn helper that bypasses `subagent/spawn.ts` / `subagent/session-dir.ts`; adding a
new on-disk path layout for subagent transcripts; moving extension logic into `lib/node/pi/` (pure helpers only; shared
helpers that import `@earendil-works/*` go in `lib/node/pi/ext/`).

**Never**: pass `SessionManager.inMemory(...)` to a spawn site (use the `PI_SUBAGENT_NO_PERSIST=1` opt-out in
`subagent.ts` if you genuinely need ephemeral runs); call provider embedding endpoints directly; let an extension grow a
chunk of pure logic that isn't covered by a vitest spec under
[`../../../tests/lib/node/pi/`](../../../tests/lib/node/pi).

## References

- [README.md](./README.md) - extension index + per-extension deep-doc table.
- [`../../../lib/node/pi/subagent/session-dir.ts`](../../../lib/node/pi/subagent/session-dir.ts) - the helper every
  spawn site goes through.
- [`../../../lib/node/pi/subagent/spawn.ts`](../../../lib/node/pi/subagent/spawn.ts) - `runOneShotAgent` plus its
  dependency-injected types.
- [`../session-usage.ts`](../session-usage.ts) - walker that proves transcripts landed on disk.
- [`../../../lib/AGENTS.md`](../../../lib/AGENTS.md) - pure-helper rules for
  [`../../../lib/node/pi/`](../../../lib/node/pi) modules consumed here.
