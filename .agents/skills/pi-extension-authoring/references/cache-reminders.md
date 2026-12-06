# Cache-safe reminder delivery

How pi extensions deliver dynamic state to the model without breaking the prompt cache. Read before adding or changing a
context-reminder producer, a final-context hook, or anything that injects todo, job, note, memory, or warning state into
the model context.

## Producers

Dynamic state belongs in standalone blocks emitted by
[`applyContextReminder`](../../../../lib/node/pi/context-reminder.ts), with a unique stable ID per producer. Return
nothing when empty. The emitter marks its block (`cacheReminderBlock`); the coordinator captures and strips only marked
blocks, so identical framed text a user typed or a tool returned stays in the conversation. Never hand-build a framed
block. Keep side effects in `before_agent_start`; never rebuild the leading system prompt or tool schemas for changing
todo/job/note state. The memory index follows the same snapshot path, not a system addendum. Because every captured
snapshot stays in history, a large, slow-changing block should be sent in full once and then as a delta acknowledged via
`cache-reminders:captured` (anchor: [`memory/delivery.ts`](../../../../lib/node/pi/memory/delivery.ts)).

## The coordinator

The emitter alone is not cache-safe: even a static body disappears from an older message on the next call.
[`cache-reminders`](../../../../config/pi/extensions/cache-reminders.md) is default-on and finalizes all producers in
`context_with_system`, capturing the composed bytes once per run, sorting IDs, and projecting a distinct anchored
snapshot instead of rewriting user/tool content. Snapshot data is persisted on the selected branch; earlier snapshots
remain byte-identical until compaction. Tool results communicate changes within the run. New user runs, resume/tree
navigation, and successful compaction refresh state; do not refresh after each tool call. Other final-context hooks must
preserve these historical items. Producers honor the shared `contextRemindersEnabled(process.env)` gate:
`PI_CACHE_REMINDERS_DISABLED=1` suppresses auto-reminders, never restores legacy delivery. When loading a producer
explicitly, also load the coordinator; bypassing the normal extension stack is not a supported reminder transport.

## State recovery and what stays in the system prompt

Use the existing consumer reducers/disk stores for state recovery; do not replace them with a transient closure.
Background terminal completions need persisted acknowledgement and must not appear in every new snapshot. Keep truly
static persona/preset/avatar addenda in the system prompt. Intentional scene folds, context reduction, and prompt/tool
changes may still invalidate a prefix; this coordinator does not redesign those features.

## Diagnostics and warnings

Diagnostics and usage warnings belong only in local UI/logs. Use
[`cache-breakpoint`](../../../../config/pi/extensions/cache-breakpoint.md) for content-free tracing and documented
native key handling, and [`cost-guard`](../../../../config/pi/extensions/cost-guard.md) for local warnings. Never inject
warning state into the prompt. Do not add guessed provider fields or run a paid smoke test without explicit approval and
a hard dollar cap.
