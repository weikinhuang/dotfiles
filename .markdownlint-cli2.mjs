// markdownlint rule settings for the whole repo (no .markdownlint.* files, which would replace this `config`).
// @public-projects/agents-tooling is private and installed by hand with `npm install --no-save`, so its custom rules
// and their hosted-profile settings are added only when it resolves.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));

// A .markdownlint.* file replaces this whole `config` for its subtree instead of merging, silently dropping the
// settings below. Fail loudly; folder overrides belong in a nested .markdownlint-cli2.jsonc `config`, which merges.
// Only files git would track are checked, so ignored output folders cannot trip it; without git the check is skipped.
/** @type {string[]} */
let replacingConfigs = [];
try {
  const listed = execFileSync(
    'git',
    [
      '-C',
      repoRoot,
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      ...['jsonc', 'json', 'yaml', 'yml'].map((ext) => `:(glob)**/.markdownlint.${ext}`),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  replacingConfigs = listed.split('\0').filter((file) => file && existsSync(new URL(file, import.meta.url)));
} catch {
  // git unavailable or not a work tree.
}
if (replacingConfigs.length > 0) {
  throw new Error(
    `${replacingConfigs.join(', ')}: .markdownlint.* files replace the root config in .markdownlint-cli2.mjs instead ` +
      'of merging with it. Move the overrides into a .markdownlint-cli2.jsonc in the same folder as ' +
      '{ "config": { ... } }, which merges with the root config, and delete the .markdownlint.* file.',
  );
}
/** @type {Record<string, unknown>} */
const config = {
  default: true,
  MD013: { line_length: 120, code_blocks: false, tables: false },
  MD024: { siblings_only: true },
};

/** @type {string[]} */
let customRules = [];
try {
  const agentsTooling =
    /** @type {{ default: { rulePaths: string[], profiles: { hosted: Record<string, unknown> } } }} */ (
      await import('@public-projects/agents-tooling/markdownlint')
    );
  customRules = agentsTooling.default.rulePaths;
  // Only the package's own rules; its base settings (default, MD013, MD024) must not override the ones above.
  for (const [rule, value] of Object.entries(agentsTooling.default.profiles.hosted)) {
    if (/^(?:authoring-guide|skill-authoring-guide)-/u.test(rule)) {
      config[rule] = value;
    }
  }
} catch (error) {
  // Not installed: lint with the built-in rules only. Anything else is a real failure.
  if (/** @type {{ code?: unknown }} */ (error).code !== 'ERR_MODULE_NOT_FOUND') {
    throw error;
  }
}

export default {
  gitignore: true,
  noBanner: true,
  noProgress: true,
  ignores: ['lib/node/pi/research/selftest-fixtures/**', 'lib/node/ai-skill-eval/prompts/**', 'plans/**'],
  config,
  customRules,
};
