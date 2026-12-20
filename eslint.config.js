import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['vendor/', 'node_modules/', 'test-results/', 'playwright-report/'] },
  js.configs.recommended,
  { rules: { 'no-unused-vars': ['error', { ignoreRestSiblings: true }], eqeqeq: ['error', 'smart'], 'no-var': 'error', 'prefer-const': ['error', { destructuring: 'all' }] } },
  { files: ['src/**', 'supabase-config.js'], languageOptions: { globals: globals.browser } },
  { files: ['scripts/**', 'tests/**', '*.config.js'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
];
