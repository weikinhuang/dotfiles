# Dotfiles

Cross-platform bash dotfiles for Linux, macOS, and WSL. Shell scripts, git utilities, plugins, and prompt customization.

## Commands

- `./dev/lint-shell.sh` -- shellcheck + shfmt on all tracked shell scripts
- `./dev/test-bats-docker.sh` -- run full bats test suite in Docker (recommended)
- `./dev/test-bats-docker.sh -q` -- quiet mode, prints only failures and a summary
- `./dev/test-bats-docker.sh tests/dotenv/bin/git-sync.bats` -- run a single test file
- `./dev/test-bats.sh` -- run tests locally (requires apt-installed bats, bats-support, bats-assert)
- `npm test` -- run the vitest suite for TypeScript helpers under `lib/node/`
- `npm run markdownlint:check` -- lint all Markdown. Folder-level overrides go in a nested `.markdownlint-cli2.jsonc` as
  `{ "config": { ... } }`, which merges with the root `.markdownlint-cli2.mjs`; lint fails on any `.markdownlint.*` file
  because those replace the root config instead
- `npm install --no-save git+<agents-tooling git URL>` -- add the optional private agents-tooling guides and
  markdownlint rules without touching `package.json`; rerun after `npm ci`

## Directory map

| Path                        | Purpose                                                                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dotenv/`                   | Core shell environment ([dotenv/AGENTS.md](./dotenv/AGENTS.md)): aliases, functions, exports, completions, prompt, and per-platform subdirs.                         |
| `dotenv/bin/`               | Git subcommands and CLI utilities added to `$PATH`                                                                                                                   |
| `dotenv/lib/`               | Internal loader and utility libraries                                                                                                                                |
| `plugins/`                  | Numbered shell plugins loaded near end of init ([plugins/AGENTS.md](./plugins/AGENTS.md))                                                                            |
| `external/`                 | Vendored third-party scripts ([external/AGENTS.md](./external/AGENTS.md)) -- do not edit in place                                                                    |
| `lib/`                      | Pure TypeScript helpers shared across extensions and session-usage CLIs ([lib/AGENTS.md](./lib/AGENTS.md))                                                           |
| `tests/`                    | Bats test files mirroring `dotenv/` structure ([tests/AGENTS.md](./tests/AGENTS.md)); TypeScript specs (`*.spec.ts`) for `lib/node/` helpers run by vitest           |
| `tests/helpers/common.bash` | Shared test setup: mock stubs, git helpers, isolated HOME                                                                                                            |
| `config/`                   | Non-shell config files and per-tool tooling ([config/AGENTS.md](./config/AGENTS.md)); pi extensions / skills / agents live under [config/pi/](./config/pi/README.md) |
| `utils/`                    | Platform setup guides and native wrappers ([utils/README.md](./utils/README.md))                                                                                     |
| `dev/`                      | Developer tooling: lint, test runners, Dockerfile                                                                                                                    |
| `bootstrap.sh`              | Installer that symlinks dotfiles into `$HOME`                                                                                                                        |

## Key patterns

### Dotenv layout

Each directory under `dotenv/` (including platform dirs) can define phase files loaded in this order: `exports`,
`functions`, `aliases`, `extra`, `env`, `completion`, `prompt`. Plugins are loaded as a separate phase from
[`plugins/`](./plugins) and `~/.bash_local.d/*.plugin` after `completion` and before `prompt`. Only create the files you
need. Platform environments load in this order: common `dotenv/` → `{darwin,linux}/` → `wsl/` → `wsl2/` → `tmux/` →
`screen/` → `ssh/`.

### Plugins

Plugins live in `plugins/` with numeric prefixes controlling load order (e.g. `00-`, `10-`, `30-`). Guard with
`command -v` checks so they no-op when the tool is absent. Users disable individual plugins via
`DOT_PLUGIN_DISABLE_<basename>=1`, with leading numeric prefixes stripped.

### Bin scripts

Scripts in `dotenv/bin/` and platform `bin/` dirs are added to `$PATH`. Git subcommands use the naming convention
`git-<name>` and are invoked as `git <name>`. Private internal scripts not intended for direct user invocation use a
`__` prefix (e.g. `__sshd-auto-start`). Include `#!/usr/bin/env bash` and `set -euo pipefail`.

For helper functions inside standalone `bin/` scripts, prefer plain helper names by default. Reserve script-specific
prefixes only when they materially improve clarity or avoid collisions during test sourcing.

Argument parsing patterns - use `genpasswd` as the reference implementation:

- **Help-only** (no other flags): use a leading `case "${1:-}" in -h | --help) ... esac`
- **Multiple options**: use a `while [[ $# -gt 0 ]]; do case "$1" in` loop with `shift`; support both `--flag value` and
  `--flag=value` forms; print an error and exit 1 on unknown args; always `exit 0` after `print_help`

Every new bin script ships with a matching bash completion file under the sibling `completion/` directory:
`dotenv/bin/foo` → `dotenv/completion/foo.bash`, `dotenv/wsl/bin/foo` → `dotenv/wsl/completion/foo.bash`, etc. Use a
small `_dot_<name>()` function with `complete -F` for scripts that have positional args, flag values, or subcommand
verbs; use the `complete -W "..."` shortcut for flag-only or trivial wrappers (add `-o default` if file completion
should still kick in for non-flag words). Private `__`-prefixed scripts don't need completions.

### Tests

Tests mirror source paths: `dotenv/bin/git-sync` → `tests/dotenv/bin/git-sync.bats`. Prefix `@test` names with the
script name and colon (e.g. `@test "git-sync: restores dirty state"`). Use `source_without_main` to unit-test internal
functions. See [TESTING.md](./TESTING.md) for the full helper API and examples.

### Hooks

The dotfiles provide `chpwd`, `precmd`, and `preexec` hooks with Zsh-like semantics. Hooks for each dotenv loading phase
are available via `dotfiles_hook_${PHASE}_{pre,post}` functions or the `dotfiles_hook_${PHASE}_{pre,post}_functions`
arrays. Declare hooks in `~/.bash_local` or `~/.bash_local.d/*.sh`.

### Shell style

`./dev/lint-shell.sh` (shfmt + shellcheck) is the source of truth. Naming conventions that tooling can't enforce
(`__dot_*` / `internal::…`, cache-write routing) live in [dotenv/AGENTS.md](./dotenv/AGENTS.md).

### Agent orchestration

Batch independent gates in one background job; collect all exit codes. Prefer `nudge: true` or one `wait` to polling.
Use cheap isolated discovery returning a file map; reserve parent calls for decisions/edits. Collapse consumed large
results once before verification, accepting a cache miss. Start fresh implementation after large discovery-only work.

### Customization model

Users customize via `~/.bash_local` and `~/.bash_local.d/*.sh` (sourced before repo built-ins). `DOT_*` config knobs are
documented in [README.md](./README.md#configuration-options); see [REFERENCE.md](./REFERENCE.md) for loader behavior.

## Boundaries

**Always**: run `./dev/lint-shell.sh` after changing shell scripts; run `./dev/test-bats-docker.sh` after modifying or
adding tests; place new tests mirroring their source path under `tests/`; update [REFERENCE.md](./REFERENCE.md) when
changing the public shell surface, including aliases, functions, env vars, git subcommands, hooks, prompt options,
plugin-exposed behavior, or commands on `$PATH`; when adding or renaming a user-facing `DOT_*` / `BASHRC_*` startup
variable, update the Configuration Options table in [README.md](./README.md#configuration-options) in lockstep with the
Startup configuration variables table in [REFERENCE.md](./REFERENCE.md) so both stay synced.

**Ask first**: adding new plugins; modifying `bootstrap.sh` or `dotenv/lib/load.sh`; adding external dependencies;
changing the dotenv loading order.

**Never**: edit files in `external/` (vendored third-party); commit secrets or credentials; remove or rename existing
dotenv layout files without updating `dotenv/lib/load.sh`; use em-dashes (`—`) for prose.

## References

- [TESTING.md](./TESTING.md) -- test framework, helpers, mock behavior, writing conventions
- [REFERENCE.md](./REFERENCE.md) -- catalog of every alias, function, env var, and `git` subcommand (intentionally over
  the 300-line reference-doc cap; treat as a tabular lookup, not narrative)
- [PROMPT.md](./PROMPT.md) -- prompt format, symbols, and customization options
- [README.md](./README.md) -- installation, configuration, hooks, file loading order
- [config/README.md](./config/README.md) -- non-shell tool configuration index (claude, codex, pi, git, vim, tmux, …)
- [utils/README.md](./utils/README.md) -- platform setup guides (macOS, WSL, Termux) and native wrappers
- [Documentation authoring guide](node_modules/@public-projects/agents-tooling/guides/authoring-guide.md) - Read before
  creating or editing any `AGENTS.md` or file under `docs/` (optional package, see Commands)
- [Skill authoring guide](node_modules/@public-projects/agents-tooling/guides/skill-authoring-guide.md) - Read before
  creating or editing a skill under `.agents/skills/` (optional package, see Commands)
