/* global globalThis */
const { startServer } = require('../../../../testing/playback-server')

module.exports = async () => {
  const srv = await startServer()
  globalThis.__bbServer = srv
  // The test files run in workers that read this.
  process.env.BB_E2E = JSON.stringify({ url: srv.url, username: srv.username, password: srv.password, token: srv.token, items: srv.items })
}
