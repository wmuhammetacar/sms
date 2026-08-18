module.exports = {
  root: true,
  env: {
    node: true,
    es2022: true,
  },
  extends: ['eslint:recommended'],
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'commonjs',
  },
  rules: {
    'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    'no-console': 'off',
    'no-constant-condition': ['error', { checkLoops: false }],
    'no-empty': ['warn', { allowEmptyCatch: true }],
    'no-async-promise-executor': 'off',
    'require-atomic-updates': 'off',
  },
  ignorePatterns: ['node_modules/', 'build/', 'scripts/backup.js'],
};