// How esbuild makes the one script of the installed engine: for scripts/build-exe.mjs, and for the test
// that looks for traces of the tests in it (tests/engine-start.test.mjs).
import { fileURLToPath } from 'node:url';

export const ENGINE_BUNDLE = {
  entryPoints: [fileURLToPath(new URL('../src/server/main.ts', import.meta.url))],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  legalComments: 'none',
  logOverride: { 'empty-import-meta': 'silent' },
};
