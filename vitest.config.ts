import { configDefaults, defineConfig } from 'vitest/config'

// These suites start POSIX shells, `sleep`/`ps`, chmod modes or symlinks. They run in the Linux CI;
// on Windows they would fail on the host before reaching the code under test.
const POSIX_ONLY = ['tests/service-script.spec.ts', 'tests/deployment.spec.ts', 'tests/environment.spec.ts', 'tests/sources.spec.ts']

// Share one React instance across DSH client packages and tests.
export default defineConfig({
  resolve: { dedupe: ['react', 'react-dom'] },
  test: {
    include: ['tests/**/*.spec.{ts,tsx}'],
    exclude: [...configDefaults.exclude, ...process.platform === 'win32' ? POSIX_ONLY : []],
  },
})
