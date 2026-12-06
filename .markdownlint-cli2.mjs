// markdownlint rule settings for the whole repo (no .markdownlint.* files, which would replace this `config`).
// @public-projects/agents-tooling is private and installed by hand with `npm install --no-save`, so its custom rules
// and their hosted-profile settings are added only when it resolves.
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
