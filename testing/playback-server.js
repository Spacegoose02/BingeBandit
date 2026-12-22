// Starts a real BingeBandit server with a small library of generated videos,
// for the playback tests of the web app (web/e2e) and the TV app
// (apps/tv/__tests__). Needs Go and ffmpeg on the PATH.
//
//   const { startServer } = require('../../testing/playback-server')
//   const srv = await startServer()   // { url, token, username, password, items, stop }
//
// BB_E2E_BINARY points at a server that's already built (it must have the web
// app embedded for the browser tests); otherwise it's built from server/ into
// a temporary folder. BB_E2E_KEEP=1 keeps the temporary folder and the log.
'use strict'

const { execFileSync, spawn } = require('node:child_process')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const USERNAME = 'playback'
const PASSWORD = 'playback-test-pass-1'
const CLIP_SECONDS = 30
const EPISODE_SECONDS = 6

function ffmpeg(args) {
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'inherit'] })
}

function makeMedia(dir) {
  const lavfi = (seconds, size = '320x240') => [
    '-f', 'lavfi', '-i', `testsrc2=duration=${seconds}:size=${size}:rate=25`,
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
  ]
  // H.264 and AAC in MP4: every client plays this as is (direct play).
  const direct = path.join(dir, 'Movies', 'Direct Clip (2024)', 'Direct Clip (2024).mp4')
  fs.mkdirSync(path.dirname(direct), { recursive: true })
  ffmpeg([...lavfi(CLIP_SECONDS), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-movflags', '+faststart', direct])
  // A sidecar subtitle file next to it.
  fs.writeFileSync(
    direct.replace(/\.mp4$/, '.en.srt'),
    '1\n00:00:00,000 --> 00:00:29,000\nHello from the subtitle file\n',
  )
  // MPEG-2 video with two MP2 audio tracks in MKV: no browser or TV plays
  // this, so the server converts it to HLS.
  const convert = path.join(dir, 'Movies', 'Convert Clip (2023)', 'Convert Clip (2023).mkv')
  fs.mkdirSync(path.dirname(convert), { recursive: true })
  ffmpeg([
    ...lavfi(CLIP_SECONDS),
    '-f', 'lavfi', '-i', `sine=frequency=880:duration=${CLIP_SECONDS}`,
    '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'mpeg2video', '-q:v', '5', '-c:a', 'mp2',
    '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=fre', '-metadata:s:a:1', 'title=Commentary',
    convert,
  ])
  // Two short episodes, for watching to the end and Up Next.
  for (const n of [1, 2]) {
    const ep = path.join(dir, 'Shows', 'Test Show (2022)', 'Season 01', `Test Show - S01E0${n} - Part ${n}.mp4`)
    fs.mkdirSync(path.dirname(ep), { recursive: true })
    ffmpeg([...lavfi(EPISODE_SECONDS), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', ep])
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.on('error', reject)
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address()
      s.close(() => resolve(port))
    })
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startServer() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-playback-'))
  let binary = process.env.BB_E2E_BINARY
  if (!binary) {
    binary = path.join(tmp, process.platform === 'win32' ? 'bingebandit.exe' : 'bingebandit')
    execFileSync('go', ['build', '-o', binary, './cmd/bingebandit'], {
      cwd: path.join(ROOT, 'server'),
      env: { ...process.env, CGO_ENABLED: '0' },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
  }
  const media = path.join(tmp, 'media')
  makeMedia(media)

  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const logFile = path.join(tmp, 'server.log')
  const log = fs.openSync(logFile, 'a')
  const proc = spawn(binary, ['-addr', `127.0.0.1:${port}`, '-data', path.join(tmp, 'data'), '-plugins', path.join(tmp, 'no-plugins'), '-update-repo', ''], {
    stdio: ['ignore', log, log],
  })
  let exited = null
  proc.on('exit', (code) => (exited = code))
  const stop = async () => {
    if (exited === null) {
      proc.kill()
      await new Promise((r) => (exited === null ? proc.once('exit', r) : r()))
    }
    fs.closeSync(log)
    if (process.env.BB_E2E_KEEP) console.log(`playback server files kept in ${tmp}`)
    else fs.rmSync(tmp, { recursive: true, force: true })
  }
  const fail = async (why) => {
    const tail = fs.readFileSync(logFile, 'utf8').split('\n').slice(-30).join('\n')
    await stop()
    throw new Error(`${why}\n--- server log ---\n${tail}`)
  }

  let token = ''
  const call = async (method, p, body) => {
    const res = await fetch(url + '/api' + p, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'BingeBandit', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`)
    return text.trim() ? JSON.parse(text) : null
  }

  try {
    for (let i = 0; ; i++) {
      if (exited !== null) return fail(`the server exited (${exited})`)
      try {
        if ((await fetch(url + '/api/health')).ok) break
      } catch {
        // not listening yet
      }
      if (i > 100) return fail('the server did not start in 20 s')
      await sleep(200)
    }
    token = (await call('POST', '/setup', { username: USERNAME, password: PASSWORD, device: 'playback tests' })).token
    await call('POST', '/admin/libraries', { name: 'Movies', kind: 'movies', paths: [path.join(media, 'Movies')], skipMarkers: true })
    await call('POST', '/admin/libraries', { name: 'Shows', kind: 'shows', paths: [path.join(media, 'Shows')], skipMarkers: true })

    // Wait for the scan to find all four files.
    const find = async () => {
      const out = {}
      for (const [key, q] of [['direct', 'Direct Clip'], ['convert', 'Convert Clip'], ['show', 'Test Show']]) {
        const res = await call('GET', `/search?q=${encodeURIComponent(q)}`)
        const items = Array.isArray(res) ? res : res.items ?? res.results ?? []
        const hit = items.find((i) => i.title === q)
        if (hit) out[key] = hit.id
      }
      return out
    }
    let found = {}
    for (let i = 0; ; i++) {
      found = await find()
      if (found.direct && found.convert && found.show) {
        const season = (await call('GET', `/items/${found.show}`)).children?.[0]
        const eps = season ? ((await call('GET', `/items/${season.id}`)).children ?? []) : []
        if (eps.length === 2) {
          found.episode1 = eps.find((e) => e.episodeNumber === 1).id
          found.episode2 = eps.find((e) => e.episodeNumber === 2).id
          break
        }
      }
      if (i > 150) return fail(`the library scan did not finish in 30 s: ${JSON.stringify(found)}`)
      await sleep(200)
    }
    return { url, token, username: USERNAME, password: PASSWORD, items: found, call, stop, logFile }
  } catch (e) {
    return fail(e.message)
  }
}

module.exports = { startServer, CLIP_SECONDS, EPISODE_SECONDS }
