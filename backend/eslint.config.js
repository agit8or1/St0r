import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      // `any` is used deliberately where a value really is untyped (e.g. catch (e: any)); implicit any is a
      // compile error (tsconfig noImplicitAny).
      '@typescript-eslint/no-explicit-any': 'off',
      // Best-effort cleanup (kill, unlink, pool.end) ignores its errors on purpose.
      'no-empty': ['error', { allowEmptyCatch: true }],
      // A leading underscore marks a name as intentionally unused; rest siblings omit fields.
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_',
        ignoreRestSiblings: true,
      }],
      // express-rate-limit deprecated its default export (a startup warning; removed in its next major).
      'no-restricted-imports': ['error', { paths: [{
        name: 'express-rate-limit', importNames: ['default'],
        message: "Use the named export: import { rateLimit } from 'express-rate-limit'.",
      }] }],
    },
  },
);
