---
name: skill-author
description: >-
  Decides whether a lesson from the current session should become a new agent skill, and where it goes. Use when the
  same friction was corrected the same way twice, when the user says "remember this", "from now on", "always do X", or
  "don't do that again", or after fixing a mistake likely to repeat, even if nobody says "skill". Routes preferences,
  must-happen rules, and repo facts elsewhere; only a repeatable multi-step procedure becomes a skill.
---

# Skill author

This skill decides when to write a skill and where to put it. How to write one is owned by the packaged skill authoring
guide (step 5).

## 1. Route the lesson first

Most lessons are not skills. Pick the first match:

1. A user preference or always-on behavior (tone, tooling habits, "always use X"): save a memory if the harness has a
   memory tool; otherwise propose a line for the user's global agent instructions.
2. Behavior that must happen every time: propose an `AGENTS.md` or global instructions line, or a hook, to the user.
   Agents often skip skills (invocation rates as low as 46% in the skill authoring guide's sources), so a skill cannot
   carry a must.
3. Knowledge about this repo (a convention, a path, a gotcha): propose an addition to the repo's `AGENTS.md` or `docs/`.
   Do not edit `AGENTS.md` or `CLAUDE.md` yourself; the user owns them.
4. A one-off fix or a single observation: do nothing.
5. A repeatable multi-step procedure with non-obvious ordering, checks, or failure handling: continue to step 2.

## 2. Check for duplicates

1. List `<project>/.agents/skills/` and `~/.agents/skills/`, where `<project>` is `git rev-parse --show-toplevel` (or
   the working directory outside git).
2. Read only the `name` and `description` frontmatter of each `SKILL.md`.
3. If your draft description overlaps one by about 70% or more, do not create a new skill. Edit it only if you authored
   it earlier in this turn; otherwise propose the edit to the user.

## 3. Pick the scope

Write only under `.agents/skills/<name>/`; never a harness-specific path such as `.claude/skills/` or
`~/.pi/agent/skills/`. First match wins:

1. Names this repo's code, build, tooling, paths, commands, or env vars: local, `<project>/.agents/skills/`.
2. A general engineering practice the user taught you, not tied to this repo: global, `~/.agents/skills/`.
3. Uncertain: local. Moving a skill to global later is cheap; spotting repo assumptions leaked into a global skill is
   not.

Create the directory if it does not exist.

## 4. Draft the description and run the trigger eval

Draft the frontmatter in memory before writing anything. Then test it with a fresh subagent, because the agent that
drafted a skill rates it generously.

1. Write 10 user messages: 5 that should trigger the skill and 5 near-misses that share its words but need something
   else. Phrase them the way users really type.
2. Spawn one evaluator subagent with a fresh context (`Task` in Claude Code, `subagent` in pi, the task tool elsewhere).
   Give it only the `name` and `description`, not the body, and ask for LOAD or SKIP per message as JSON:
   `[{"msg": "...", "verdict": "LOAD"}]`.
3. Decide:
   - 10/10 correct: write the skill.
   - 9/10: revise once and rerun all 10; write only at 10/10. Fix the category the miss belongs to; do not paste the
     failing message's keywords into the description.
   - 8/10 or lower, or a failed revision: abandon. Save a memory instead if the harness has one.
4. With no subagent tool, write the skill and log the eval as `skipped` for later review.

If the skill must work on local models, also run it through the `ai-skill-eval` CLI (see the `ai-skill-eval` skill)
against those models.

## 5. Write the skill

Read `node_modules/@public-projects/agents-tooling/guides/skill-authoring-guide.md` in the current repo and follow it
for frontmatter keys, the description, body patterns, bundled files, and size. If that file is missing, stop and tell
the user the skill authoring guide comes from the private `@public-projects/agents-tooling` package, which is required.
They install it from its git URL with `npm install --save-dev`, or `npm install --no-save` in a repo that should not
list it. Do not guess the URL.

If the repo's markdownlint config loads the package rules, run its markdownlint script on the new `SKILL.md` and fix
what it reports.

## 6. Log it

Append one tab-separated line to `~/.agents/skill-author.log`, for local and global skills alike:

```text
<ISO-8601-timestamp>\t<name>\t<local|global>\t<eval>\t<absolute-path-to-SKILL.md>\t<one-line rationale>
```

The eval column is `10-of-10`, `9-of-10-revised`, or `skipped`. The log is append-only;
`grep skipped ~/.agents/skill-author.log` finds skills that bypassed the evaluator.
