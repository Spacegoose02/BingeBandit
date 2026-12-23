import { createRequire } from 'node:module'
import type { FullConfig } from '@playwright/test'

const require = createRequire(import.meta.url)
const { startServer } = require('../../testing/playback-server.js')

// Starts the server once for every test; the tests read where it is and
// what it holds from BB_E2E (see fixtures.ts).
export default async function globalSetup(_config: FullConfig) {
  const srv = await startServer()
  process.env.BB_E2E = JSON.stringify({ url: srv.url, username: srv.username, password: srv.password, token: srv.token, items: srv.items })
  return async () => {
    await srv.stop()
  }
}
