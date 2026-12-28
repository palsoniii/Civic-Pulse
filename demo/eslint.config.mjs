import globals from 'globals';
import base from '../eslint.config.mjs';

export default [
  { ignores: ['tmp/**', '.vercel/**'] },
  ...base,
  { files: ['app/**', 'console/**', 'e2e/**'], languageOptions: { globals: globals.browser } },
];
