/* global globalThis */
module.exports = async () => {
  await globalThis.__bbServer?.stop()
}
