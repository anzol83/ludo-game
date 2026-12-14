import { defineConfig } from 'vitest/config';

// One test runner for the whole monorepo. Each workspace is its own project
// so server tests run in Node and future client tests can run in jsdom.
export default defineConfig({
  test: {
    projects: ['shared', 'server', 'client'],
  },
});
