import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import nodeSecurity from 'eslint-plugin-node-security';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ['dist/', 'web/app/', 'node_modules/'],
  },
  {
    files: ['src/**/*.ts', 'web-ui/src/**/*.{ts,tsx}', 'vite.config.ts'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['src/**/*.ts'],
    plugins: { 'node-security': nodeSecurity },
    rules: {
      'node-security/require-stream-error-handler': 'error',
    },
  },
);
