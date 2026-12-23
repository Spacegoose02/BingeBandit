import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test'

export interface Server {
  url: string
  username: string
  password: string
  token: string
  items: { direct: number; convert: number; show: number; episode1: number; episode2: number }
}

export const server: Server = JSON.parse(process.env.BB_E2E ?? '{}')

interface WatchState {
  position: number
  duration: number
  watched: boolean
}

/** Talks to the server as the test account, outside the browser. */
export class Api {
  constructor(private req: APIRequestContext) {}
  private headers = { Authorization: `Bearer ${server.token}`, 'X-Requested-With': 'BingeBandit' }
  async get<T>(path: string): Promise<T> {
    const res = await this.req.get(server.url + path, { headers: this.headers })
    expect(res.ok(), `GET ${path}: ${res.status()}`).toBeTruthy()
    return (await res.json()) as T
  }
  async post(path: string, data: unknown = {}) {
    const res = await this.req.post(server.url + path, { headers: this.headers, data })
    expect(res.ok(), `POST ${path}: ${res.status()}`).toBeTruthy()
  }
  watch = async (id: number) => (await this.get<{ item: { watch: WatchState } }>(`/api/items/${id}`)).item.watch
  fileOf = async (id: number) => (await this.get<{ files: { id: number }[] }>(`/api/items/${id}`)).files[0].id
  /** Starts a title over: no saved position, not watched. */
  reset = (id: number) => this.post(`/api/items/${id}/unwatched`)
}

export const test = base.extend<{ api: Api }>({
  baseURL: async ({}, use) => use(server.url),
  api: async ({ playwright }, use) => {
    const req = await playwright.request.newContext()
    await use(new Api(req))
    await req.dispose()
  },
  // Signed in, with "Who's watching?" already answered.
  page: async ({ page }, use) => {
    const res = await page.request.post(server.url + '/api/auth/login', {
      data: { username: server.username, password: server.password, device: 'playback tests' },
      headers: { 'X-Requested-With': 'BingeBandit' },
    })
    expect(res.ok()).toBeTruthy()
    await page.addInitScript(() => {
      try {
        sessionStorage.setItem('bb:profilePicked', '1')
      } catch {
        // about:blank has no storage
      }
    })
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    await use(page)
    expect(errors, 'errors thrown in the page').toEqual([])
  },
})

export { expect }

/** The player's <video>: where it is, whether it's playing and whether it failed. */
export async function videoState(page: Page) {
  return page.locator('video').first().evaluate((v: HTMLVideoElement) => ({
    time: v.currentTime,
    paused: v.paused,
    ended: v.ended,
    error: v.error ? `${v.error.code} ${v.error.message}` : '',
    src: v.currentSrc,
  }))
}

/** Waits until the video has played past `seconds` of its own clock. */
export async function playsPast(page: Page, seconds: number) {
  await expect
    .poll(async () => {
      const s = await videoState(page)
      if (s.error) throw new Error(`the video failed: ${s.error}`)
      return s.time
    }, { message: `the video plays past ${seconds} s`, timeout: 30_000 })
    .toBeGreaterThan(seconds)
}

/** Opens the player the way people do: from the title's page, so Back returns there. */
export async function openPlayer(page: Page, id: number, query = '') {
  await page.goto(`/item/${id}`)
  await page.waitForLoadState('networkidle')
  await page.evaluate((to) => {
    history.pushState(null, '', to)
    dispatchEvent(new PopStateEvent('popstate'))
  }, `/play/${id}${query}`)
}
