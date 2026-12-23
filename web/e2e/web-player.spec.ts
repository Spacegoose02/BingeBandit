// The web app's own player (Player.tsx) against a real server: direct play,
// conversion to HLS, resuming, seeking, audio and subtitle tracks, and
// watching to the end.
import { test, expect, server, videoState, playsPast, openPlayer } from './fixtures'

const { direct, convert, episode1, episode2 } = server.items

test('plays an H.264 file as is and saves where you stopped', async ({ page, api }) => {
  await api.reset(direct)
  await openPlayer(page, direct)
  await expect(page.getByText('Direct Play')).toBeVisible()
  await playsPast(page, 4)
  expect((await videoState(page)).src).toContain(`/api/files/${await api.fileOf(direct)}/direct`)

  // Leaving the player reports where it got to.
  const at = (await videoState(page)).time
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`/item/${direct}$`))
  await expect.poll(async () => (await api.watch(direct)).position).toBeGreaterThanOrEqual(Math.floor(at) - 1)
  expect((await api.watch(direct)).watched).toBe(false)
})

test('resumes from a saved position', async ({ page, api }) => {
  await api.reset(direct)
  await page.goto(`/play/${direct}?t=15`)
  await playsPast(page, 15.5)
  // It started there, not at 0 and played through.
  expect((await videoState(page)).time).toBeLessThan(25)
})

test('converts a file the browser cannot play, and stops converting on leaving', async ({ page, api }) => {
  await api.reset(convert)
  const fileId = await api.fileOf(convert)
  const started = page.waitForResponse((r) => r.url().includes(`/api/files/${fileId}/transcode`) && r.request().method() === 'POST')
  await openPlayer(page, convert)
  const res = await started
  expect(res.ok()).toBeTruthy()
  const session = (await res.json()).session.id as string
  await expect(page.getByText('Converting')).toBeVisible()
  await playsPast(page, 4)
  expect((await videoState(page)).src).toMatch(/^blob:/) // hls.js

  const stopped = page.waitForRequest((r) => r.method() === 'DELETE' && r.url().endsWith(`/api/transcode/${session}`))
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await stopped
  await expect.poll(async () => (await api.watch(convert)).position).toBeGreaterThanOrEqual(3)
})

test('seeks forward in a converted stream and plays on from there', async ({ page, api }) => {
  await api.reset(convert)
  await page.goto(`/play/${convert}`)
  await playsPast(page, 2)
  // The right arrow skips 10 s. Past what's converted so far the player
  // starts a new conversion there; within it, it moves in the stream.
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowRight')
  const seekBar = page.getByRole('slider', { name: 'Seek' })
  await expect.poll(async () => Number(await seekBar.inputValue())).toBeGreaterThanOrEqual(20)
  const at = Number(await seekBar.inputValue())
  await expect.poll(async () => Number(await seekBar.inputValue()), { timeout: 20_000 }).toBeGreaterThan(at + 2)
  expect((await videoState(page)).error).toBe('')
})

test('switches the audio track by converting with the one picked', async ({ page, api }) => {
  await api.reset(convert)
  await page.goto(`/play/${convert}`)
  await playsPast(page, 2)
  await page.getByRole('button', { name: 'Options' }).click()
  const again = page.waitForRequest((r) => r.url().includes('/transcode') && r.method() === 'POST')
  await page.getByRole('button', { name: /Commentary/ }).click()
  const body = (await again).postDataJSON() as { audioStream: number; start: number }
  expect(body.audioStream).toBe(2) // the second audio track is the file's third stream
  expect(body.start).toBeGreaterThan(1) // carries on from where it was
  await playsPast(page, 1)
})

test('shows subtitles from a file next to the video, and turns them off', async ({ page, api }) => {
  await api.reset(direct)
  await page.goto(`/play/${direct}`)
  await playsPast(page, 1)
  const cue = page.getByText('Hello from the subtitle file')
  await page.getByRole('button', { name: 'Options' }).click()
  await page.getByRole('button', { name: 'Off', exact: true }).click()
  await expect(cue).toBeHidden()
  await page.getByRole('button', { name: 'Options' }).click()
  await page.getByRole('button', { name: /English.*External/ }).click()
  await expect(cue).toBeVisible()
})

test('plays an episode to the end, marks it watched and goes on to the next', async ({ page, api }) => {
  await api.reset(episode1)
  await api.reset(episode2)
  await page.goto(`/play/${episode1}`)
  await expect(page.getByText(/Up next/)).toBeVisible({ timeout: 30_000 })
  await expect(page.getByText(/Part 2/)).toBeVisible()
  await expect.poll(async () => (await api.watch(episode1)).watched).toBe(true)
  await page.getByRole('button', { name: 'Play now' }).click()
  await expect(page).toHaveURL(new RegExp(`/play/${episode2}`))
  await playsPast(page, 1)
})
