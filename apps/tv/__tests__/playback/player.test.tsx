/**
 * The TV app's player (src/screens/Player.tsx) against a real server: what
 * it hands ExoPlayer, and what it tells the server as ExoPlayer plays. The
 * video element is a stand-in (see setup.js), so these tests call its
 * callbacks the way ExoPlayer does; the URLs it was given are fetched for
 * real to check the server serves them.
 */
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import Video from 'react-native-video'
import Player from '../../src/screens/Player'
import { saveSession } from '../../src/api'
import { NavContext, type Nav, type Route } from '../../src/nav'

interface Server {
  url: string
  username: string
  password: string
  items: { direct: number; convert: number; episode1: number; episode2: number }
}
// Set by global-setup.js.
declare const process: { env: Record<string, string | undefined> }
const server: Server = JSON.parse(process.env.BB_E2E ?? '{}')
const { direct, convert, episode1, episode2 } = server.items

let token = ''

async function call<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(server.url + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BingeBandit', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}`)
  const text = await res.text()
  return (text ? JSON.parse(text) : null) as T
}
const watch = async (id: number) => (await call<{ item: { watch: { position: number; watched: boolean } } }>('GET', `/api/items/${id}`)).item.watch
const fileOf = async (id: number) => (await call<{ files: { id: number }[] }>('GET', `/api/items/${id}`)).files[0].id
const reset = (id: number) => call('POST', `/api/items/${id}/unwatched`)

beforeAll(async () => {
  // Signed in the way the TV app signs in.
  const res = await call<{ token: string; user: never }>('POST', '/api/auth/login', { username: server.username, password: server.password, device: 'TV playback tests' })
  token = res.token
  await saveSession({ server: server.url, token: res.token, user: res.user, profileChosen: true })
})

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Polls `check` (letting React and the network run) until it passes. */
async function waitFor<T>(what: string, check: () => T | Promise<T>, timeout = 15000): Promise<T> {
  const until = Date.now() + timeout
  let last: unknown
  for (;;) {
    try {
      const v = await check()
      if (v) return v
    } catch (e) {
      last = e
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}${last ? `: ${last}` : ''}`)
    await act(() => sleep(50))
  }
}

interface Mounted {
  tree: ReactTestRenderer
  nav: { back: number; replaced: Route[] }
  /** The props the player gave ExoPlayer last. */
  video: () => Record<string, any>
  unmount: () => Promise<void>
}

async function mount(id: number, start = 0): Promise<Mounted> {
  const navLog = { back: 0, replaced: [] as Route[] }
  const nav: Nav = {
    push: () => undefined,
    replace: (r: Route) => {
      navLog.replaced.push(r)
    },
    back: () => {
      navLog.back++
    },
  }
  let tree!: ReactTestRenderer
  await act(async () => {
    tree = create(
      <NavContext.Provider value={nav}>
        <Player id={id} start={start} />
      </NavContext.Provider>,
    )
  })
  const video = () => {
    const found = tree.root.findAllByType(Video)
    if (found.length !== 1) throw new Error(`${found.length} video elements`)
    return found[0].props
  }
  return {
    tree,
    nav: navLog,
    video,
    unmount: async () => {
      await act(async () => tree.unmount())
    },
  }
}

/** ExoPlayer loading the source and playing from `from` to `to` (its own clock), a quarter second at a time. */
async function play(m: Mounted, from: number, to: number) {
  const v = m.video()
  await act(async () => v.onLoad?.({ duration: 30, currentTime: from, naturalSize: { width: 320, height: 240, orientation: 'landscape' }, audioTracks: [], textTracks: [], videoTracks: [] }))
  for (let t = from; t <= to; t += 0.25) {
    const cb = m.video().onProgress
    await act(async () => cb?.({ currentTime: t, playableDuration: to + 5, seekableDuration: 30 }))
  }
}

test('plays an H.264 file as is, and saves where it stopped', async () => {
  await reset(direct)
  const fileId = await fileOf(direct)
  const m = await mount(direct)
  const src = await waitFor('a source', () => m.video().source?.uri && m.video().source)
  expect(src.uri).toMatch(new RegExp(`^${server.url}/api/files/${fileId}/direct`))
  expect(src.headers.Authorization).toBe(`Bearer ${token}`)

  // What ExoPlayer would fetch: the file in byte ranges.
  const part = await fetch(src.uri, { headers: { ...src.headers, Range: 'bytes=0-99' } })
  expect(part.status).toBe(206)
  expect((await part.arrayBuffer()).byteLength).toBe(100)

  await play(m, 0, 11)
  // A report every 10 s of playing.
  await waitFor('the 10 s report', async () => (await watch(direct)).position >= 10)
  await play(m, 11, 14)
  await m.unmount()
  // Leaving reports the last position.
  await waitFor('the last report', async () => (await watch(direct)).position >= 13.5)
  expect((await watch(direct)).watched).toBe(false)
})

test('resumes from where it was started', async () => {
  await reset(direct)
  const m = await mount(direct, 12)
  const src = await waitFor('a source', () => m.video().source?.uri && m.video().source)
  expect(src.startPosition).toBe(12000)
  await m.unmount()
})

test('shows subtitles from a file next to the video', async () => {
  await reset(direct)
  const m = await mount(direct)
  await waitFor('a source', () => m.video().source?.uri)
  await play(m, 0, 2)
  await waitFor('the subtitle cue', () => m.tree.root.findAll((n) => typeof n.props.children === 'string' && n.props.children.includes('Hello from the subtitle file')).length > 0)
  await m.unmount()
})

test('converts a file this TV cannot play, and frees the conversion on leaving', async () => {
  await reset(convert)
  const m = await mount(convert)
  const src = await waitFor('a source', () => m.video().source?.uri && m.video().source)
  expect(src.type).toBe('m3u8')
  expect(src.uri).toMatch(new RegExp(`^${server.url}/api/transcode/\\w+/`))

  // The playlist and its first segment, as ExoPlayer would fetch them.
  const playlist = await waitFor('the playlist', async () => {
    const r = await fetch(src.uri, { headers: src.headers })
    const text = r.ok ? await r.text() : ''
    return /\.ts|\.m4s|\.m3u8/.test(text.replace(/^#.*$/gm, '')) ? text : ''
  })
  expect(playlist.startsWith('#EXTM3U')).toBe(true)

  await play(m, 0, 11)
  await waitFor('the 10 s report', async () => (await watch(convert)).position >= 10)
  await m.unmount()
  // The server stops the conversion once the player says so.
  await waitFor('the conversion to end', async () => (await fetch(src.uri, { headers: src.headers })).status === 404)
})

test('converts a file that fails to play as is', async () => {
  await reset(direct)
  const m = await mount(direct)
  await waitFor('direct play', () => m.video().source?.uri?.includes('/direct'))
  const onError = m.video().onError
  await act(async () => onError({ error: { errorString: 'decoder failed' } }))
  const src = await waitFor('a conversion', () => m.video().source?.type === 'm3u8' && m.video().source)
  expect(src.uri).toContain('/api/transcode/')
  await m.unmount()
})

test('marks an episode watched at the end and goes on to the next', async () => {
  await reset(episode1)
  await reset(episode2)
  const m = await mount(episode1)
  await waitFor('a source', () => m.video().source?.uri)
  await play(m, 0, 6)
  const onEnd = m.video().onEnd
  await act(async () => onEnd())
  await waitFor('watched', async () => (await watch(episode1)).watched)
  await waitFor('the next episode', () => m.nav.replaced.length > 0)
  expect(m.nav.replaced[0]).toMatchObject({ name: 'player', id: episode2, start: 0 })
  await m.unmount()
})
