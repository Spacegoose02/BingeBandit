import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { useAuth } from '../auth'
import { IPTVLinks } from '../components/IPTVLinks'
import { Icon } from '../components/Icon'
import { InstallApp } from '../components/InstallApp'
import { desktop } from '../desktop'
import { PasscodeSettings } from '../components/Passcode'
import { Profiles } from '../components/Profiles'
import { PushSettings } from '../components/PushSettings'
import { useApi, useDocumentTitle } from '../hooks'
import { commonLanguages, languageName } from '../format'
import { hueArea, hueSyncOn, setHueArea, setHueSync, setStillWatchingAfter, stillWatchingAfter } from '../devicePrefs'
import { hueModeNames, useHueMode, type HueMode } from '../lights'
import { createPasskey, passkeyErrorMessage, passkeysSupported } from '../passkeys'
import type { APIKey, DeviceSession, Identity, Passkey, PluginLinks, Prefs } from '../types'

function when(ts: number) {
  return ts ? new Date(ts * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never'
}

/** Turns a browser user agent into "Chrome on Windows"; app-provided names pass through. */
function deviceName(d: string) {
  if (!d) return 'Unknown device'
  if (!d.startsWith('Mozilla/')) return d
  const browser = /Edg\//.test(d) ? 'Edge' : /Firefox\//.test(d) ? 'Firefox' : /Chrome\//.test(d) ? 'Chrome' : /Safari\//.test(d) ? 'Safari' : 'A browser'
  const os = /Windows/.test(d) ? 'Windows' : /Android/.test(d) ? 'Android' : /iPhone|iPad/.test(d) ? 'iOS' : /Mac OS X/.test(d) ? 'macOS' : /Linux/.test(d) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

/** Pages that running plugins offer, such as the Watchlist RSS feeds page. */
function PluginPages() {
  const { data } = useApi<PluginLinks[]>('/api/plugins')
  if (!data) return null
  const hue = data.some((p) => p.id === 'hue-sync')
  const gameLights = data.some((p) => p.id === 'game-lights')
  return (
    <>
      {data.some((p) => p.pages.length > 0) && (
        <div className="panel form" style={{ marginBottom: 20 }}>
          <h3>Plugins</h3>
          <div className="list">
            {data.flatMap((p) =>
              p.pages.map((pg) => (
                <a key={p.id + pg.path} className="list-row" href={`/api/plugins/${p.id}${pg.path.startsWith('/') ? '' : '/'}${pg.path}`} target="_blank" rel="noreferrer">
                  <div className="grow">
                    <div>{pg.title}</div>
                    <div className="muted small">{p.name}</div>
                  </div>
                  <Icon name="next" size={16} />
                </a>
              )),
            )}
          </div>
        </div>
      )}
      {hue && <HueSync />}
      {gameLights && <GameLightsSwitch />}
    </>
  )
}

/**
 * Hue Sync for this profile (off until picked, saved by the plugin), then
 * this browser's own switch and room. The TV app shows its own switch, type
 * and room once Hue Sync is on for the profile (here or in its Settings).
 */
function HueSync() {
  const { mode, setMode } = useHueMode()
  const [on, setOn] = useState(hueSyncOn)
  const [area, setArea] = useState(hueArea)
  // Rooms and zones from the Hue app; missing when the plugin isn't running.
  const { data: areas } = useApi<{ id: string; name: string; type: string }[]>('/api/plugins/hue-sync/areas')
  const toggle = (v: boolean) => {
    setHueSync(v)
    setOn(v)
  }
  const pickArea = (id: string) => {
    setHueArea(id)
    setArea(id)
  }
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Hue Sync</h3>
      <label>
        For this profile
        <select value={mode ?? 'off'} disabled={!mode} onChange={(e) => setMode(e.target.value as HueMode).catch((err) => alert(err.message))}>
          {(Object.keys(hueModeNames) as HueMode[]).map((m) => (
            <option key={m} value={m}>
              {hueModeNames[m]}
            </option>
          ))}
        </select>
        <span className="muted small">
          Sync: the lights follow the colours on screen. Theater: they dim while something plays and come back up when you pause or stop. Each TV can pick its own
          type, room and on / off in the TV app's Settings; it can turn Hue Sync on for the profile there too.
        </span>
      </label>
      {mode && mode !== 'off' && (
        <label className="check">
          <input type="checkbox" checked={on} onChange={(e) => toggle(e.target.checked)} />
          Use it in this browser
        </label>
      )}
      {mode && mode !== 'off' && on && !!areas?.length && (
        <label>
          Lights in
          <select value={area} onChange={(e) => pickArea(e.target.value)}>
            <option value="">Every light Hue Sync uses</option>
            {(['Room', 'Zone', 'Entertainment'] as const).map((type) => {
              const list = areas.filter((a) => (a.type === 'Zone' || a.type === 'Entertainment' ? a.type : 'Room') === type)
              return (
                !!list.length && (
                  <optgroup key={type} label={{ Room: 'Rooms', Zone: 'Zones', Entertainment: 'Entertainment areas (smoothest)' }[type]}>
                    {list.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </optgroup>
                )
              )
            })}
          </select>
          <span className="muted small">
            Pick the room or zone this screen is in: all of its lights follow the picture, and a TV in another room can sync its own lights at the same time. An entertainment area (made in the Hue app) streams 25 updates a second.
          </span>
        </label>
      )}
      {mode && mode !== 'off' && <p className="muted small">The browser switch and room only change this browser. Your other devices each have their own.</p>}
    </div>
  )
}

/** This profile's Game Lights switch (off until turned on); the rest is on My Game Lights. */
function GameLightsSwitch() {
  const base = '/api/plugins/game-lights/me'
  const { data, reload } = useApi<{ person: Record<string, unknown> & { enabled?: boolean; off?: boolean } }>(`${base}/state`)
  if (!data) return null
  const p = data.person
  const set = async (enabled: boolean) => {
    await api.put(`${base}/settings`, { ...p, enabled, off: false }).catch((e) => alert(e.message))
    reload()
  }
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Game Lights</h3>
      <label className="check">
        <input type="checkbox" checked={!!p.enabled} onChange={(e) => set(e.target.checked)} />
        Flash the Hue lights when my teams score
      </label>
      {p.enabled && p.off && <p className="muted small">Stopped from the TV app for now. Start it again there, or turn it off and on here.</p>}
      <p className="muted small">
        Off until you turn it on, for each profile. Your teams come from <Link to="/sports">Sports</Link>; the delay and colours are on{' '}
        <a href={`${base}`} target="_blank" rel="noreferrer">My Game Lights</a>. Each TV then turns it on for itself and picks its room in the TV app's Settings.
      </p>
    </div>
  )
}

/** In the Windows app: open BingeBandit when this PC signs in, for a living-room PC. */
function StartWithWindows() {
  const startup = desktop?.startup
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    startup?.get().then(setOn, () => undefined)
  }, [startup])
  if (!startup || on === null) return null
  const set = async (next: boolean) => {
    setOn(next)
    const now = await startup.set(next).catch(() => !next)
    if (now !== null) setOn(now)
  }
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>This PC</h3>
      <label className="check">
        <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
        Start BingeBandit when Windows starts
      </label>
      <p className="muted small">For a living-room PC: BingeBandit opens full screen as soon as Windows signs in. Turn on automatic sign-in in Windows to skip the password too.</p>
    </div>
  )
}

function Sharing() {
  const { user, refresh } = useAuth()
  if (!user) return null
  const toggle = async (share: boolean) => {
    await api.put('/api/me/share-activity', { share }).catch((e) => alert(e.message))
    refresh()
  }
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Sharing</h3>
      <label className="check">
        <input type="checkbox" checked={user.shareActivity} onChange={(e) => toggle(e.target.checked)} />
        Show other people on this server what I'm watching right now
      </label>
      <p className="muted small">They see the title and how far in you are, never your device or location.</p>
      <RecommendOptIn />
    </div>
  )
}

function RecommendOptIn() {
  const { data, reload } = useApi<{ accept: boolean; enabled?: boolean }>('/api/me/recommendations')
  if (!data || data.enabled === false) return null
  const toggle = async (accept: boolean) => {
    await api.put('/api/me/recommendations', { accept }).catch((e) => alert(e.message))
    reload()
  }
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={data.accept} onChange={(e) => toggle(e.target.checked)} />
        Let other people on this server recommend movies and shows to me
      </label>
      <p className="muted small">Recommendations show up in a “Recommended for You” row on Home.</p>
    </>
  )
}

function TwoFactor() {
  const { user, refresh } = useAuth()
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [recovery, setRecovery] = useState<string[] | null>(null)
  const [error, setError] = useState('')
  if (!user) return null

  const start = async () => {
    setError('')
    try {
      setSetup(await api.post<{ secret: string; uri: string }>('/api/me/2fa/setup'))
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const enable = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      const res = await api.post<{ recoveryCodes: string[] }>('/api/me/2fa/enable', { code })
      setRecovery(res.recoveryCodes)
      setSetup(null)
      setCode('')
      refresh()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const disable = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      await api.post('/api/me/2fa/disable', { password })
      setPassword('')
      setRecovery(null)
      refresh()
    } catch (err) {
      setError((err as Error).message)
    }
  }

  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Two-step sign-in</h3>
      {recovery && (
        <div className="recovery">
          <p>
            <strong>Two-step sign-in is on.</strong> Save these recovery codes somewhere safe. Each one works once if you lose
            your phone. They won't be shown again.
          </p>
          <ul className="recovery-codes">
            {recovery.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <button type="button" className="btn btn-glass btn-sm" onClick={() => navigator.clipboard?.writeText(recovery.join('\n'))}>
            Copy codes
          </button>
        </div>
      )}
      {user.totpEnabled ? (
        <form className="form" onSubmit={disable}>
          {!recovery && <p className="muted">On. Signing in asks for a code from your authenticator app.</p>}
          <label>
            Password to turn it off
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
          </label>
          {error && <div className="form-error">{error}</div>}
          <div className="actions">
            <button className="btn btn-glass danger">Turn off two-step sign-in</button>
          </div>
        </form>
      ) : setup ? (
        <form className="form" onSubmit={enable}>
          <p className="muted">
            In your authenticator app (Google Authenticator, 1Password, Authy…), add an account with this key, or open the link
            on your phone.
          </p>
          <code className="totp-secret">{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
          <a className="small" href={setup.uri}>Open in authenticator app</a>
          <label>
            Then enter the 6-digit code it shows
            <input value={code} onChange={(e) => setCode(e.target.value)} required inputMode="numeric" autoComplete="one-time-code" placeholder="123456" />
          </label>
          {error && <div className="form-error">{error}</div>}
          <div className="actions">
            <button className="btn btn-primary">Turn on</button>
            <button type="button" className="btn btn-glass" onClick={() => setSetup(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          <p className="muted">Off. Add a code from your phone on top of your password when you sign in.</p>
          {error && <div className="form-error">{error}</div>}
          <div className="actions">
            <button type="button" className="btn btn-primary" onClick={start}>Set up two-step sign-in</button>
          </div>
        </>
      )}
    </div>
  )
}

function Passkeys() {
  const { user } = useAuth()
  const { data: keys, reload } = useApi<Passkey[]>('/api/me/passkeys')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!user || user.ownerId || !keys) return null
  const supported = passkeysSupported()

  const add = async () => {
    setError('')
    setBusy(true)
    try {
      const { flow, options } = await api.post<{ flow: string; options: unknown }>('/api/me/passkeys/begin')
      let credential
      try {
        credential = await createPasskey(options)
      } catch (err) {
        setError(passkeyErrorMessage(err))
        return
      }
      const name = prompt('Name this passkey (for example "MacBook" or "iPhone")', '') ?? ''
      await api.post('/api/me/passkeys', { flow, credential, name })
      reload()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const rename = async (k: Passkey) => {
    const name = prompt('New name', k.name)
    if (!name?.trim()) return
    await api.put(`/api/me/passkeys/${k.id}`, { name }).catch((e) => setError(e.message))
    reload()
  }
  const remove = async (k: Passkey) => {
    if (!confirm(`Remove "${k.name}"? Also delete it from the device or password manager that holds it.`)) return
    await api.del(`/api/me/passkeys/${k.id}`).catch((e) => setError(e.message))
    reload()
  }
  const when = (unix: number) => new Date(unix * 1000).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })

  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Passkeys</h3>
      <p className="muted">
        Sign in with your fingerprint, face or device PIN instead of a password and code. A passkey lives on your phone, computer or
        password manager and only works for this server.
      </p>
      {keys.length > 0 && (
        <div className="list">
          {keys.map((k) => (
            <div key={k.id} className="list-row">
              <Icon name="key" />
              <div className="grow">
                <div>{k.name}</div>
                <div className="muted small">
                  Added {when(k.createdAt)} · {k.lastUsedAt ? `last used ${when(k.lastUsedAt)}` : 'not used yet'}
                </div>
              </div>
              <button type="button" className="btn btn-glass btn-sm" onClick={() => rename(k)}>Rename</button>
              <button type="button" className="btn btn-glass btn-sm danger" onClick={() => remove(k)} aria-label={`Remove ${k.name}`}>
                <Icon name="trash" size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      {!supported && (
        <p className="muted small">
          This browser can't make passkeys on this address. Passkeys need the server's https:// address (or localhost on the server
          itself).
        </p>
      )}
      {error && <div className="form-error">{error}</div>}
      <div className="actions">
        <button type="button" className="btn btn-primary" onClick={add} disabled={!supported || busy}>
          <Icon name="plus" size={18} /> Add a passkey
        </button>
      </div>
    </div>
  )
}

function LinkedAccounts() {
  const { data: providers } = useApi<{ id: number; name: string }[]>('/api/auth/oidc')
  const { data: linked, reload } = useApi<Identity[]>('/api/me/identities')
  const [params, setParams] = useSearchParams()
  const [error, setError] = useState(params.get('sso_error') ?? '')
  const justLinked = params.get('linked')
  if (!providers?.length && !linked?.length) return null

  const link = async (id: number) => {
    setError('')
    try {
      const { url } = await api.post<{ url: string }>(`/api/me/identities/${id}/link`)
      window.location.href = url
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const unlink = async (i: Identity) => {
    if (!confirm(`Unlink your ${i.providerName} account? You won't be able to sign in with it until you link it again.`)) return
    setError('')
    try {
      await api.del(`/api/me/identities/${i.id}`)
      reload()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const unlinked = (providers ?? []).filter((p) => !linked?.some((i) => i.providerId === p.id))

  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Linked accounts</h3>
      <p className="muted small">Sign in with these instead of your password.</p>
      {justLinked && (
        <div className="form-ok">
          Your {justLinked} account is linked.{' '}
          <button type="button" className="link-btn" onClick={() => setParams({}, { replace: true })}>Dismiss</button>
        </div>
      )}
      {linked && linked.length > 0 && (
        <div className="list">
          {linked.map((i) => (
            <div key={i.id} className="list-row">
              <div className="grow">
                <div>{i.providerName}</div>
                <div className="muted small">
                  {i.email || 'No email shared'} · linked {when(i.createdAt)} · last used {when(i.lastUsed)}
                </div>
              </div>
              <button className="btn btn-glass btn-sm" onClick={() => unlink(i)}>Unlink</button>
            </div>
          ))}
        </div>
      )}
      {unlinked.length > 0 && (
        <div className="actions">
          {unlinked.map((p) => (
            <button key={p.id} type="button" className="btn btn-glass" onClick={() => link(p.id)}>
              Link {p.name}
            </button>
          ))}
        </div>
      )}
      {error && <div className="form-error">{error}</div>}
    </div>
  )
}

interface TraktState {
  configured: boolean
  account: { username: string; autoSync: boolean; connectedAt: number; lastSync: number; lastError?: string } | null
  pendingNew?: number
  pendingAll?: number
}

function Trakt() {
  const { user } = useAuth()
  const { data, reload } = useApi<TraktState>('/api/me/trakt')
  const [code, setCode] = useState<{ userCode: string; verificationUrl: string; interval: number } | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState('')

  // Poll while a code is showing.
  useEffect(() => {
    if (!code) return
    let stopped = false
    let timer = 0
    const poll = async () => {
      try {
        const acc = await api.post<TraktState['account'] | undefined>('/api/me/trakt/poll')
        if (stopped) return
        if (acc) {
          setCode(null)
          setMsg({ ok: true, text: `Connected as ${acc.username}. New things you finish will be added to your Trakt history.` })
          reload()
          return
        }
        timer = window.setTimeout(poll, Math.max(code.interval, 1) * 1000)
      } catch (err) {
        if (!stopped) {
          setCode(null)
          setMsg({ ok: false, text: (err as Error).message })
        }
      }
    }
    timer = window.setTimeout(poll, Math.max(code.interval, 1) * 1000)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [code, reload])

  if (!data) return null
  const act = async (label: string, f: () => Promise<string>) => {
    setBusy(label)
    setMsg(null)
    try {
      setMsg({ ok: true, text: await f() })
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
    } finally {
      setBusy('')
      reload()
    }
  }
  const connect = () =>
    act('connect', async () => {
      setCode(await api.post('/api/me/trakt/connect'))
      return ''
    })
  const importHistory = () =>
    act('import', async () => {
      const s = await api.post<{ plays: number; duplicates: number; watched: number; seen: number; matched: number; unmatchedCount: number }>(
        '/api/me/trakt/import',
      )
      return `Read ${s.seen} plays from Trakt; ${s.matched} are in your libraries. Added ${s.plays} to your history${
        s.duplicates ? ` (${s.duplicates} were already here)` : ''
      } and marked ${s.watched} watched.${
        s.unmatchedCount ? ` ${s.unmatchedCount} ${s.unmatchedCount === 1 ? "title isn't" : "titles aren't"} on this server.` : ''
      }`
    })
  const push = (all: boolean) =>
    act('push', async () => {
      const r = await api.post<{ movies: number; episodes: number; notFound: number }>('/api/me/trakt/push', { all })
      return `Sent ${r.movies} movies and ${r.episodes} episodes to Trakt.${r.notFound ? ` Trakt didn't recognise ${r.notFound}.` : ''}`
    })
  const setAuto = async (autoSync: boolean) => {
    await api.put('/api/me/trakt', { autoSync }).catch((e) => alert(e.message))
    reload()
  }
  const disconnect = async () => {
    if (!confirm('Disconnect Trakt? Your Trakt history stays as it is.')) return
    await api.del('/api/me/trakt').catch((e) => alert(e.message))
    setMsg(null)
    reload()
  }
  const acc = data.account

  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Trakt</h3>
      {!data.configured && !acc ? (
        <p className="muted small">
          Keep your Trakt history (and apps that read it, like Yamtrack) up to date with what you watch here.{' '}
          {user?.isAdmin ? (
            <>
              First add a Trakt app under <Link to="/admin/settings">Settings → Trakt</Link>.
            </>
          ) : (
            'Ask your server admin to set up Trakt first.'
          )}
        </p>
      ) : acc ? (
        <>
          <p className="muted small">
            Connected as <strong>{acc.username}</strong>
            {acc.lastSync > 0 && <> · last synced {when(acc.lastSync)}</>}
          </p>
          {acc.lastError && <div className="form-error">Last sync failed: {acc.lastError}</div>}
          <label className="check">
            <input type="checkbox" checked={acc.autoSync} onChange={(e) => setAuto(e.target.checked)} />
            Add what I finish here to my Trakt history automatically
          </label>
          <div className="actions">
            <button type="button" className="btn btn-glass" disabled={!!busy} onClick={importHistory}>
              {busy === 'import' ? 'Importing…' : 'Import my Trakt history'}
            </button>
            {(data.pendingAll ?? 0) > 0 && (
              <button type="button" className="btn btn-glass" disabled={!!busy} onClick={() => push(true)}>
                {busy === 'push' ? 'Sending…' : `Send ${data.pendingAll} plays to Trakt`}
              </button>
            )}
            <button type="button" className="btn btn-glass danger" onClick={disconnect}>Disconnect</button>
          </div>
          {(data.pendingAll ?? 0) > 0 && (
            <p className="muted small">
              {data.pendingAll} finished plays aren't on Trakt yet
              {(data.pendingNew ?? 0) < (data.pendingAll ?? 0) && ', mostly from before you connected (those are only sent when you ask)'}.
            </p>
          )}
        </>
      ) : code ? (
        <div className="link-code">
          <p className="muted">
            Go to{' '}
            <a href={code.verificationUrl} target="_blank" rel="noreferrer">
              {code.verificationUrl.replace(/^https?:\/\//, '')}
            </a>{' '}
            and enter
          </p>
          <div className="link-code-value">{code.userCode}</div>
          <p className="muted small">Waiting for you to approve it on Trakt…</p>
          <button type="button" className="btn btn-glass btn-sm" onClick={() => setCode(null)}>Cancel</button>
        </div>
      ) : (
        <>
          <p className="muted small">Keep your Trakt history (and apps that read it, like Yamtrack) up to date with what you watch here.</p>
          <div className="actions">
            <button type="button" className="btn btn-primary" disabled={!!busy} onClick={connect}>Connect Trakt</button>
          </div>
        </>
      )}
      {msg?.text && <div className={msg.ok ? 'form-ok' : 'form-error'}>{msg.text}</div>}
    </div>
  )
}

function Downloads() {
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>Download my history</h3>
      <p className="muted small">Everything you've watched here, with TMDB ids so other apps can match it.</p>
      <div className="actions">
        <a className="btn btn-glass" href="/api/me/export/history.csv" download>
          <Icon name="download" size={16} /> Watch history (CSV)
        </a>
        <a className="btn btn-glass" href="/api/me/export/letterboxd.csv" download>
          <Icon name="download" size={16} /> Movies for Letterboxd
        </a>
      </div>
      <p className="muted small">
        Letterboxd: Settings → Import &amp; Export → Import your data, then pick the file.
      </p>
    </div>
  )
}

function Devices() {
  const { data: sessions, reload } = useApi<DeviceSession[]>('/api/me/sessions')
  const revoke = async (s: DeviceSession) => {
    await api.del(`/api/me/sessions/${s.id}`).catch((e) => alert(e.message))
    reload()
  }
  return (
    <div className="panel" style={{ marginBottom: 20 }}>
      <header className="panel-head">
        <h3>Signed-in devices</h3>
        <Link to="/link" className="btn btn-glass btn-sm">
          <Icon name="tv" size={16} /> Link a TV
        </Link>
      </header>
      <div className="list">
        {sessions?.map((s) => (
          <div key={s.id} className="list-row">
            <div className="grow">
              <div>
                <span title={s.device}>{deviceName(s.device)}</span> {s.current && <span className="pill ok">This device</span>}
              </div>
              <div className="muted small">
                {s.ip} · last active {when(s.lastSeen)} · signed in {when(s.createdAt)}
              </div>
            </div>
            {!s.current && (
              <button className="btn btn-glass btn-sm" onClick={() => revoke(s)}>
                Sign out
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function APIKeys() {
  const { data: keys, reload } = useApi<APIKey[]>('/api/me/keys')
  const { data: channels } = useApi<unknown[]>('/api/live/channels')
  const [name, setName] = useState('')
  const [limited, setLimited] = useState(true)
  const [created, setCreated] = useState<string | null>(null)
  const [error, setError] = useState('')
  const create = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try {
      const res = await api.post<{ key: string }>('/api/me/keys', { name, limited })
      setCreated(res.key)
      setName('')
      reload()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  const remove = async (k: APIKey) => {
    if (!confirm(`Delete the key "${k.name}"? Anything using it stops working.`)) return
    await api.del(`/api/me/keys/${k.id}`).catch((e) => alert(e.message))
    reload()
  }
  return (
    <div className="panel form" style={{ marginBottom: 20 }}>
      <h3>API keys</h3>
      <p className="muted small">
        For scripts, Home Assistant, or IPTV apps that load the playlist and guide URLs. A full key acts as you, with your library
        access{' '}(and admin powers, if you have them). A read-only key only reads Live TV, artwork and plugin feeds such as the
        watchlist RSS feed, which is all a link in another app needs. Send it as <code>Authorization: Bearer …</code> or{' '}
        <code>?token=…</code>.
      </p>
      {created && (
        <div className="recovery">
          <p>Copy your new key now. It won't be shown again.</p>
          <code className="totp-secret">{created}</code>
          <div className="actions">
            <button type="button" className="btn btn-glass btn-sm" onClick={() => navigator.clipboard?.writeText(created)}>Copy</button>
            <button type="button" className="btn btn-glass btn-sm" onClick={() => setCreated(null)}>Done</button>
          </div>
        </div>
      )}
      {keys && keys.length > 0 && (
        <div className="list">
          {keys.map((k) => (
            <div key={k.id} className="list-row">
              <div className="grow">
                <div>{k.name}</div>
                <div className="muted small">
                  <code>{k.prefix}…</code> · {k.limited ? 'read-only' : 'full access'} · created {when(k.createdAt)} · last used {when(k.lastUsed)}
                </div>
              </div>
              <button className="btn btn-glass btn-sm danger" onClick={() => remove(k)} aria-label={`Delete ${k.name}`}>
                <Icon name="trash" size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      <form className="inline-form" onSubmit={create}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Key name, e.g. TiviMate" required />
        <label className="check">
          <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} /> Read-only: Live TV and feeds
        </label>
        <button className="btn btn-primary">Create key</button>
      </form>
      {error && <div className="form-error">{error}</div>}
      {!!channels?.length && (
        <>
          <h3 style={{ marginTop: 20 }}>Live TV in other apps</h3>
          <p className="muted small">Your own playlist and guide, with the channels you can watch.</p>
          <IPTVLinks onCreated={reload} />
        </>
      )}
    </div>
  )
}

function PlaybackPrefs() {
  const { data } = useApi<Prefs>('/api/me/prefs')
  const [p, setP] = useState<Prefs | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => setP(data), [data])
  if (!p) return null

  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => setP({ ...p, [k]: v })
  const save = async (e: FormEvent) => {
    e.preventDefault()
    try {
      setP(await api.put<Prefs>('/api/me/prefs', p))
      setMsg({ ok: true, text: 'Playback settings saved.' })
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
    }
  }
  const langSelect = (value: string, onChange: (v: string) => void, emptyLabel: string) => (
    <select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{emptyLabel}</option>
      {commonLanguages.map((l) => (
        <option key={l} value={l}>{languageName(l)}</option>
      ))}
    </select>
  )

  return (
    <form className="panel form" onSubmit={save} style={{ marginBottom: 20 }}>
      <h3>Playback</h3>
      <div className="field-grid">
        <label>
          Preferred audio language
          {langSelect(p.audioLanguage, (v) => set('audioLanguage', v), "File's default track")}
        </label>
        <label>
          Subtitle language
          {langSelect(p.subtitleLanguage, (v) => set('subtitleLanguage', v), 'None')}
        </label>
        <label className="span-2">
          Show subtitles
          <select value={p.subtitleMode} onChange={(e) => set('subtitleMode', e.target.value as Prefs['subtitleMode'])}>
            <option value="auto">When the audio is in another language (plus forced subtitles)</option>
            <option value="always">Always</option>
            <option value="forced">Only forced subtitles (foreign dialogue, signs)</option>
            <option value="off">Never</option>
          </select>
        </label>
        <label>
          Subtitle size
          <select value={p.subtitleSize} onChange={(e) => set('subtitleSize', e.target.value as Prefs['subtitleSize'])}>
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
          </select>
        </label>
        <label className="check" style={{ alignSelf: 'end' }}>
          <input type="checkbox" checked={p.subtitleBackground} onChange={(e) => set('subtitleBackground', e.target.checked)} />
          Dark box behind subtitles
        </label>
      </div>
      <div className="field-grid">
        <label>
          Intros
          <select value={p.skipIntro} onChange={(e) => set('skipIntro', e.target.value as Prefs['skipIntro'])}>
            <option value="button">Show a Skip Intro button</option>
            <option value="auto">Skip automatically</option>
            <option value="off">Don't offer to skip</option>
          </select>
        </label>
        <label>
          End credits
          <select value={p.skipCredits} onChange={(e) => set('skipCredits', e.target.value as Prefs['skipCredits'])}>
            <option value="button">Show a Next button</option>
            <option value="auto">Go to the next episode automatically</option>
            <option value="off">Don't offer to skip</option>
          </select>
        </label>
        <label>
          Recaps (“Previously on…”)
          <select value={p.skipRecap ?? 'button'} onChange={(e) => set('skipRecap', e.target.value as Prefs['skipRecap'])}>
            <option value="button">Show a Skip Recap button</option>
            <option value="auto">Skip automatically</option>
            <option value="off">Don't offer to skip</option>
          </select>
        </label>
        <label>
          Ad breaks in recordings
          <select value={p.skipAds ?? 'button'} onChange={(e) => set('skipAds', e.target.value as Prefs['skipAds'])}>
            <option value="button">Show a Skip Ad button</option>
            <option value="auto">Skip automatically</option>
            <option value="off">Don't offer to skip</option>
          </select>
        </label>
        <HeroTrailersToggle />
      </div>
      <div className="field-grid">
        <label>
          Before a movie
          <select value={p.preRollTrailers} onChange={(e) => set('preRollTrailers', Number(e.target.value))}>
            <option value={0}>No trailers</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>{n === 1 ? '1 trailer' : `${n} trailers`} of other movies</option>
            ))}
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={p.preRollIntro} onChange={(e) => set('preRollIntro', e.target.checked)} />
        Play the server's intro video before a movie (when your admin has set one)
      </label>
      <label className="check">
        <input type="checkbox" checked={p.becauseRows !== false} onChange={(e) => set('becauseRows', e.target.checked)} />
        Show “Because you watched” and “Because you liked” rows on Home
      </label>
      <p className="muted small">
        Trailers are of movies here you haven't watched, newest first, never rated above the movie you're starting. They play only when a
        movie starts from the beginning. A trailer file in the movie's folder (“-trailer” or a Trailers folder) is used first; the TV app
        plays only those, and YouTube trailers play on the web.
      </p>
      <label className="check">
        <input type="checkbox" checked={p.autoQuality} onChange={(e) => set('autoQuality', e.target.checked)} />
        Lower the quality automatically when playback keeps buffering
      </label>
      <label className="check">
        <input type="checkbox" checked={p.autoPlayNext} onChange={(e) => set('autoPlayNext', e.target.checked)} />
        Play the next episode automatically
      </label>
      {p.autoPlayNext && <StillWatchingPick />}
      <label className="check">
        <input type="checkbox" checked={p.notifyEpisodes} onChange={(e) => set('notifyEpisodes', e.target.checked)} />
        Tell me when new episodes arrive for shows I watch or have on my watchlist
      </label>
      <label className="check">
        <input type="checkbox" checked={p.notifyRecordings} onChange={(e) => set('notifyRecordings', e.target.checked)} />
        Tell me when my recordings finish or fail
      </label>
      <label>
        Before games of the <Link to="/sports">teams I follow</Link>
        <select value={p.gameAlertMinutes} onChange={(e) => set('gameAlertMinutes', Number(e.target.value))}>
          <option value={0}>Don't tell me</option>
          {[5, 15, 30, 60, 120].map((m) => (
            <option key={m} value={m}>
              Tell me {m < 60 ? `${m} minutes` : m === 60 ? 'an hour' : '2 hours'} before
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={p.notifyGameScores} onChange={(e) => set('notifyGameScores', e.target.checked)} />
        Tell me the final score when their games end
      </label>
      <label className="check">
        <input type="checkbox" checked={p.scoreBug} onChange={(e) => set('scoreBug', e.target.checked)} />
        Show their live score in a corner while I watch something else
      </label>
      <label>
        Before Live TV shows I follow
        <select value={p.liveAlertMinutes} onChange={(e) => set('liveAlertMinutes', Number(e.target.value))}>
          <option value={0}>Don't tell me</option>
          {[5, 10, 15, 30, 60].map((m) => (
            <option key={m} value={m}>
              Tell me {m < 60 ? `${m} minutes` : 'an hour'} before
            </option>
          ))}
        </select>
        <span className="muted small">
          {p.liveFollows?.length
            ? `Following ${p.liveFollows.join(', ')}. Follow or stop following a show from the `
            : 'Follow a show with the bell on it in the '}
          <Link to="/live">Live TV guide</Link> or by holding OK on it in the TV app's guide.
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={p.notifyTogether} onChange={(e) => set('notifyTogether', e.target.checked)} />
        Let people invite me to watch together
      </label>
      <label className="check">
        <input type="checkbox" checked={p.quietWhilePlaying} onChange={(e) => set('quietWhilePlaying', e.target.checked)} />
        Don't pop up alerts or invitations while I'm watching something (they wait under the bell)
      </label>
      {msg && <div className={msg.ok ? 'form-ok' : 'form-error'}>{msg.text}</div>}
      <div className="actions">
        <button className="btn btn-primary">Save playback settings</button>
      </div>
    </form>
  )
}

export default function Account() {
  useDocumentTitle('Account')
  const { user, refresh } = useAuth()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const hasPassword = user?.hasPassword ?? true

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api.put('/api/me/password', { current, new: next })
      setMsg({ ok: true, text: hasPassword ? 'Password changed. Your other devices will need to sign in again.' : 'Password set. You can now sign in with it too. Your other devices will need to sign in again.' })
      setCurrent('')
      setNext('')
      if (!hasPassword) refresh()
    } catch (err) {
      setMsg({ ok: false, text: (err as Error).message })
    }
  }

  return (
    <div className="page narrow">
      <h1>Account</h1>
      <p className="muted">
        Signed in as <strong>{user?.profileName ?? user?.username}</strong>
        {user?.isAdmin && ' (admin)'}
      </p>
      <Profiles />
      <PlaybackPrefs />
      <InstallApp />
      <StartWithWindows />
      <PushSettings />
      <Sharing />
      <Trakt />
      <PluginPages />
      <Downloads />
      <LinkedAccounts />
      {/* Two-step sign-in guards the password; single sign-on accounts rely on their provider's. */}
      {hasPassword && <TwoFactor />}
      <Passkeys />
      <PasscodeSettings />
      <Devices />
      <APIKeys />
      <form className="panel form" onSubmit={submit}>
        <h3>{hasPassword ? 'Change password' : 'Set a password'}</h3>
        {hasPassword ? (
          <label>
            Current password
            <input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} required autoComplete="current-password" />
          </label>
        ) : (
          <p className="muted small">Your account was made by single sign-on. Set a password to also sign in with your username, for example on a TV.</p>
        )}
        <label>
          New password
          <input type="password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={8} autoComplete="new-password" />
        </label>
        {msg && <div className={msg.ok ? 'form-ok' : 'form-error'}>{msg.text}</div>}
        <button className="btn btn-primary">{hasPassword ? 'Update password' : 'Set password'}</button>
      </form>
    </div>
  )
}

/** "Are you still watching?": after how many episodes in a row it asks, on this browser or TV. */
function StillWatchingPick() {
  const [after, setAfter] = useState(stillWatchingAfter)
  return (
    <label>
      Ask “Are you still watching?” (this device)
      <select
        value={after}
        onChange={(e) => {
          const n = Number(e.target.value)
          setStillWatchingAfter(n)
          setAfter(n)
        }}
      >
        <option value={0}>Never</option>
        <option value={1}>After every episode</option>
        {[2, 3, 4, 5, 6, 8, 10].map((n) => (
          <option key={n} value={n}>
            After {n} episodes in a row{n === 3 ? ' (default)' : ''}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Trailers playing in the spotlight on Home: a choice for this browser. */
function HeroTrailersToggle() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem('bb.heroTrailers') !== 'off'
    } catch {
      return true
    }
  })
  return (
    <label className="check" style={{ alignSelf: 'end' }}>
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked)
          try {
            localStorage.setItem('bb.heroTrailers', e.target.checked ? 'on' : 'off')
          } catch {
            /* private window */
          }
        }}
      />
      Play trailers, muted, at the top of Home (this browser)
    </label>
  )
}
