// The Windows app shows this web app full screen and plays videos in mpv
// through the bridge in apps/desktop/src/preload.js (window.bbDesktop). Here a
// stand-in bridge records what the page asks mpv to do and plays mpv's part
// by sending its events, so the page's side runs against a real server.
// apps/desktop/test/mpv.test.js covers mpv's side with a real mpv.
import type { Page } from '@playwright/test'
import { test, expect, server, openPlayer } from './fixtures'
import type { DesktopEvent, DesktopPlay } from '../src/desktop'

const { direct, convert, episode1, episode2 } = server.items

interface Recorded {
  plays: DesktopPlay[]
  commands: [string, unknown][]
  released: number
}

async function withFakeMpv(page: Page) {
  await page.addInitScript(() => {
    const rec = { plays: [] as unknown[], commands: [] as unknown[], released: 0 }
    const listeners = new Set<(e: unknown) => void>()
    const w = window as unknown as Record<string, unknown>
    w.__mpv = rec
    w.__mpvSend = (e: unknown) => listeners.forEach((cb) => cb(e))
    w.bbDesktop = {
      player: 'mpv',
      features: ['live', 'together', 'ui'],
      play: async (req: unknown) => void rec.plays.push(req),
      command: async (name: string, arg: unknown) => void rec.commands.push([name, arg]),
      release: async () => void rec.released++,
      onEvent: (cb: (e: unknown) => void) => {
        listeners.add(cb)
        return () => listeners.delete(cb)
      },
    }
  })
}

const recorded = (page: Page) => page.evaluate(() => (window as unknown as { __mpv: Recorded }).__mpv)
const send = (page: Page, e: DesktopEvent) => page.evaluate((ev) => (window as unknown as { __mpvSend: (e: unknown) => void }).__mpvSend(ev), e)
/** mpv's clock running from `from` to `to`, a second at a time, as its time events do. */
async function playFor(page: Page, from: number, to: number, duration: number) {
  for (let t = from; t <= to; t++) await send(page, { type: 'time', position: t, duration, paused: false })
}

test.beforeEach(async ({ page }) => withFakeMpv(page))

test('hands the file to mpv where it left off, signed in, with its subtitles', async ({ page, api, request }) => {
  await api.reset(direct)
  const fileId = await api.fileOf(direct)
  await openPlayer(page, direct, '?t=12')
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(1)
  const req = (await recorded(page)).plays[0]
  expect(req.url).toBe(`/api/files/${fileId}/direct`)
  expect(req.start).toBe(12)
  expect(req.title).toBe('Direct Clip')

  // What mpv will fetch: the file, in byte ranges so it can seek, and the
  // sidecar subtitles as WebVTT. The app signs mpv in with this token.
  const auth = { Authorization: `Bearer ${server.token}` }
  const part = await request.get(server.url + req.url, { headers: { ...auth, Range: 'bytes=0-99' } })
  expect(part.status()).toBe(206)
  expect((await part.body()).length).toBe(100)
  expect(req.subUrl, 'the English sidecar subtitles are picked').toBeTruthy()
  const vtt = await request.get(server.url + req.subUrl!.url, { headers: auth })
  expect(await vtt.text()).toContain('Hello from the subtitle file')
})

test('saves progress from mpv and goes back when mpv closes', async ({ page, api }) => {
  await api.reset(direct)
  await openPlayer(page, direct)
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(1)
  await playFor(page, 0, 9, 30)
  await send(page, { type: 'closed', position: 9 })
  await expect(page).toHaveURL(new RegExp(`/item/${direct}$`))
  await expect.poll(async () => (await api.watch(direct)).position).toBeGreaterThanOrEqual(8)
  expect((await api.watch(direct)).watched).toBe(false)
})

test('plays files a browser cannot as they are', async ({ page, api }) => {
  await api.reset(convert)
  await openPlayer(page, convert)
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(1)
  expect((await recorded(page)).plays[0].url).toBe(`/api/files/${await api.fileOf(convert)}/direct`)
})

test('an episode that ends is marked watched and the next one starts', async ({ page, api }) => {
  await api.reset(episode1)
  await api.reset(episode2)
  await openPlayer(page, episode1)
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(1)
  await playFor(page, 0, 6, 6)
  await send(page, { type: 'end' })
  await expect.poll(async () => (await api.watch(episode1)).watched).toBe(true)
  await expect(page).toHaveURL(new RegExp(`/play/${episode2}`))
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(2)
  expect((await recorded(page)).plays[1].url).toBe(`/api/files/${await api.fileOf(episode2)}/direct`)
})

test('shows what mpv reports as an error', async ({ page, api }) => {
  await api.reset(direct)
  await openPlayer(page, direct)
  await expect.poll(async () => (await recorded(page)).plays.length).toBe(1)
  await send(page, { type: 'error', message: 'mpv could not open the file' })
  await expect(page.getByText('mpv could not open the file')).toBeVisible()
  expect((await recorded(page)).commands).toContainEqual(['stop', undefined])
})
