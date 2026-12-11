// ESLint flat config (required since ESLint 9).
const js = require('@eslint/js');
const globals = require('globals');

// Design and maintainability limits (Phase 3, section 5.3): the JavaScript counterparts of the
// Checkstyle and PMD design checks (CyclomaticComplexity, ExcessiveMethodLength, NcssCount,
// ExcessiveParameterList, AvoidDeeplyNestedIfStmts). They are warnings, so `npm run lint` reports
// them without failing CI; the rules that guard against real defects are errors.
const qualityRules = {
  complexity: ['warn', 10],
  'max-lines-per-function': ['warn', { max: 50, skipBlankLines: true, skipComments: true }],
  'max-statements': ['warn', 20],
  'max-depth': ['warn', 3],
  'max-params': ['warn', 4],
  'max-lines': ['warn', { max: 400, skipBlankLines: true, skipComments: true }],
  'no-param-reassign': 'warn',
  'consistent-return': 'warn',
  'no-await-in-loop': 'warn',
  'require-await': 'warn',
  // Every if/else/for/while body in braces (PMD IfStmtsMustUseBraces, Checkstyle NeedBraces).
  curly: ['error', 'all'],
  // Logging goes through src/utils/logger.js (PMD AvoidConsoleStatements).
  'no-console': 'error',
};

module.exports = [
  {
    ignores: ['node_modules/', 'coverage/'],
  },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^(req|res|next|_)' }],
      'prefer-const': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always'],
      ...qualityRules,
    },
  },
  {
    // Command-line scripts (npm run db:*) talk to the person running them on the terminal.
    files: ['src/database/**/*.js'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    files: ['tests/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.jest,
      },
    },
    rules: {
      // A describe() block is one long function by design; size limits do not apply to tests.
      'max-lines-per-function': 'off',
      'max-statements': 'off',
      'max-lines': 'off',
      'no-await-in-loop': 'off',
      // Mock implementations are async without awaiting anything, on purpose.
      'require-await': 'off',
      'no-console': 'off',
    },
  },
  {
    // System tests: the callbacks of page.evaluate()/waitForFunction() run inside Chrome.
    files: ['tests/system/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
];
