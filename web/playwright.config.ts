import { defineConfig } from '@playwright/test'

// Playback tests: a real server (built from ../server with this web app
// embedded, so run `npm run build` first) playing generated videos in
// Chromium. `npm run test:playback`; see e2e/README.md.
export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  // One server for every test; each test plays its own title, so they could
  // run side by side, but the conversions share the CPU.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    trace: 'retain-on-failure',
    video: 'off',
    launchOptions: {
      // Videos start without a click, the way they do after the click that opened the player.
      args: ['--autoplay-policy=no-user-gesture-required'],
      executablePath: process.env.BB_E2E_CHROMIUM || undefined,
    },
  },
})
