import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // @ludo/shared ships TypeScript source, so it is bundled into the server output.
  noExternal: ['@ludo/shared'],
});
