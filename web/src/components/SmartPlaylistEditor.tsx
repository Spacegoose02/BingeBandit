import { useEffect, useMemo, useState } from 'react'
import { api, img } from '../api'
import { episodeLabel } from '../format'
import { useApi } from '../hooks'
import type { Library, Playlist, SmartPlaylist, SmartPreviewRow, SmartRule } from '../types'
import { ChipsInput } from './ChipsInput'
import { Icon } from './Icon'
import { Modal } from './Modal'

/** Ready-made word lists for the usual holidays. A trailing * matches word starts. */
const PRESETS: { name: string; terms: string[] }[] = [
  { name: 'Christmas', terms: ['christmas*', 'xmas', 'santa', 'holiday', 'holidays', 'mistletoe', 'reindeer', 'snowman', 'grinch', 'north pole', 'nativity', 'yuletide'] },
  { name: 'Halloween', terms: ['halloween', 'trick or treat', 'treehouse of horror', 'costume', 'haunted', 'pumpkin*', 'jack-o-lantern'] },
  { name: 'Thanksgiving', terms: ['thanksgiving', 'turkey', 'pilgrim*'] },
  { name: 'Valentine’s Day', terms: ["valentine's", 'valentine', 'valentines'] },
]

const fieldName: Record<string, string> = { title: 'title', plot: 'plot', keyword: 'TMDB keyword', show: 'show name' }

/**
 * Builds or edits a smart playlist: words to look for in episode and movie
 * titles and plots, the libraries to look in, and a preview where misses are
 * unticked. Titles added by hand (the + button anywhere) show as pinned.
 */
export function SmartPlaylistEditor({ playlist, onClose }: { playlist?: Playlist; onClose: (saved?: Playlist) => void }) {
  const { data: libraries } = useApi<Library[]>('/api/libraries')
  const { data: existing } = useApi<SmartPlaylist>(playlist ? `/api/playlists/${playlist.id}/smart` : null)
  const [name, setName] = useState(playlist?.name ?? '')
  const [rule, setRule] = useState<SmartRule>({ terms: [], exclude: [], libraryIds: [], episodes: true, movies: false })
  const [pinned, setPinned] = useState<number[]>([])
  const [excluded, setExcluded] = useState<number[]>([])
  const [loaded, setLoaded] = useState(!playlist)
  const [rows, setRows] = useState<SmartPreviewRow[] | null>(null)
  const [more, setMore] = useState(false)
  const [previewError, setPreviewError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState<Record<string, boolean>>({})

  const videoLibs = useMemo(() => libraries?.filter((l) => l.kind === 'movies' || l.kind === 'shows') ?? [], [libraries])

  useEffect(() => {
    if (!existing) return
    setRule({ ...existing.rule, exclude: existing.rule.exclude ?? [] })
    setPinned(existing.pinned)
    setExcluded(existing.excluded)
    setLoaded(true)
  }, [existing])

  // A new playlist starts in every TV library.
  useEffect(() => {
    if (!playlist && videoLibs.length && rule.libraryIds.length === 0) {
      setRule((r) => ({ ...r, libraryIds: videoLibs.filter((l) => l.kind === 'shows').map((l) => l.id) }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoLibs])

  const ready = rule.terms.length > 0 && rule.libraryIds.length > 0 && (rule.episodes || rule.movies)
  const ruleKey = JSON.stringify(rule)
  useEffect(() => {
    if (!loaded || !ready) {
      setRows(null)
      return
    }
    let stale = false
    const t = setTimeout(async () => {
      try {
        const res = await api.post<{ rows: SmartPreviewRow[]; more: boolean }>('/api/playlists/smart/preview', { rule, pinned, excluded: [] })
        if (!stale) {
          setRows(res.rows)
          setMore(res.more)
          setPreviewError('')
        }
      } catch (e) {
        if (!stale) setPreviewError((e as Error).message)
      }
    }, 400)
    return () => {
      stale = true
      clearTimeout(t)
    }
    // Pins only add rows; re-running on every tick would reshuffle the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ruleKey, loaded, ready])

  const isIn = (r: SmartPreviewRow) => !excluded.includes(r.item.id) && (!!r.word || pinned.includes(r.item.id))
  const setIn = (r: SmartPreviewRow, on: boolean) => {
    const id = r.item.id
    if (on) {
      setExcluded((x) => x.filter((e) => e !== id))
      if (!r.word) setPinned((p) => (p.includes(id) ? p : [...p, id]))
    } else {
      setPinned((p) => p.filter((e) => e !== id))
      if (r.word) setExcluded((x) => (x.includes(id) ? x : [...x, id]))
    }
  }

  // Grouped by show, movies together, in the playlist's order.
  const groups = useMemo(() => {
    const out: { key: string; title: string; rows: SmartPreviewRow[] }[] = []
    for (const r of rows ?? []) {
      const key = r.item.kind === 'episode' ? `show:${r.item.showId}` : 'movies'
      const title = r.item.kind === 'episode' ? r.item.showTitle || 'Episodes' : 'Movies'
      const g = out.find((x) => x.key === key)
      if (g) g.rows.push(r)
      else out.push({ key, title, rows: [r] })
    }
    return out
  }, [rows])
  const chosen = rows?.filter(isIn).length ?? 0

  const toggleLib = (id: number) =>
    setRule({ ...rule, libraryIds: rule.libraryIds.includes(id) ? rule.libraryIds.filter((x) => x !== id) : [...rule.libraryIds, id] })
  const addPreset = (terms: string[]) => setRule({ ...rule, terms: [...rule.terms, ...terms.filter((t) => !rule.terms.some((x) => x.toLowerCase() === t))] })

  const save = async () => {
    setError('')
    if (!name.trim()) return setError('Name the playlist.')
    if (!ready) return setError('Add at least one word and pick a library.')
    setSaving(true)
    // Only keep exclusions of titles the rule still finds, so the list doesn't grow forever.
    const found = new Set((rows ?? []).filter((r) => r.word).map((r) => r.item.id))
    const smart = { rule, pinned, excluded: more ? excluded : excluded.filter((id) => found.has(id)) }
    try {
      let saved: Playlist
      if (playlist) {
        if (name.trim() !== playlist.name) await api.put(`/api/playlists/${playlist.id}`, { name })
        saved = await api.put<Playlist>(`/api/playlists/${playlist.id}/smart`, smart)
      } else {
        saved = await api.post<Playlist>('/api/playlists', { name, smart })
      }
      onClose(saved)
    } catch (e) {
      setError((e as Error).message)
      setSaving(false)
    }
  }

  return (
    <Modal title={playlist ? `Edit ${playlist.name}` : 'New smart playlist'} onClose={() => onClose()} wide>
      <div className="form smart-editor">
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Kids Christmas" autoFocus={!playlist} />
        </label>
        <label>
          Find these words
          <ChipsInput value={rule.terms} onChange={(terms) => setRule({ ...rule, terms })} placeholder="christmas, santa, xmas… press Enter after each" />
        </label>
        <div className="smart-presets">
          <span className="muted small">Add words for</span>
          {PRESETS.map((p) => (
            <button type="button" key={p.name} className="btn btn-glass btn-sm" onClick={() => addPreset(p.terms)}>
              <Icon name="plus" size={14} /> {p.name}
            </button>
          ))}
        </div>
        <label>
          But not these words
          <ChipsInput value={rule.exclude} onChange={(exclude) => setRule({ ...rule, exclude })} placeholder="Optional, e.g. holly" />
        </label>
        <p className="muted small" style={{ margin: 0 }}>
          Words match whole words in an episode&rsquo;s title, plot or show name, and in a movie&rsquo;s title, plot or TMDB keywords. End a word with * to match
          anything starting with it (christmas* finds Christmastime).
        </p>
        <div className="label">Look in</div>
        <div className="check-list smart-libs">
          {videoLibs.map((l) => (
            <label key={l.id} className="check">
              <input type="checkbox" checked={rule.libraryIds.includes(l.id)} onChange={() => toggleLib(l.id)} />
              {l.name}
            </label>
          ))}
        </div>
        <div className="label">Include</div>
        <div className="check-list smart-libs">
          <label className="check">
            <input type="checkbox" checked={rule.episodes} onChange={(e) => setRule({ ...rule, episodes: e.target.checked })} /> Episodes
          </label>
          <label className="check">
            <input type="checkbox" checked={rule.movies} onChange={(e) => setRule({ ...rule, movies: e.target.checked })} /> Movies
          </label>
        </div>

        <div className="schedule-head">
          <div className="label">
            {rows ? `${chosen} of ${rows.length} titles in the playlist${more ? ' (showing the first 3,000)' : ''}` : 'Matches'}
          </div>
        </div>
        {!ready && <div className="muted small">Add a word and pick a library to see what it finds.</div>}
        {previewError && <div className="form-error">{previewError}</div>}
        {ready && rows?.length === 0 && <div className="muted small">Nothing matches yet.</div>}
        <div className="smart-preview">
          {groups.map((g) => {
            const inCount = g.rows.filter(isIn).length
            const expanded = open[g.key] ?? groups.length <= 8
            return (
              <div key={g.key} className="smart-group">
                <div className="smart-group-head">
                  <input
                    type="checkbox"
                    checked={inCount === g.rows.length}
                    ref={(el) => {
                      if (el) el.indeterminate = inCount > 0 && inCount < g.rows.length
                    }}
                    onChange={(e) => g.rows.forEach((r) => setIn(r, e.target.checked))}
                    aria-label={`Include all of ${g.title}`}
                  />
                  <button type="button" className="smart-group-toggle" onClick={() => setOpen({ ...open, [g.key]: !expanded })}>
                    <span>{g.title}</span>
                    <span className="muted small">
                      {inCount} of {g.rows.length}
                    </span>
                    <Icon name={expanded ? 'arrowUp' : 'arrowDown'} size={16} />
                  </button>
                </div>
                {expanded &&
                  g.rows.map((r) => {
                    const art = img(r.item.kind === 'episode' ? r.item.backdrop || r.item.showBackdrop : r.item.poster, 'w185')
                    return (
                      <label key={r.item.id} className={`smart-row ${isIn(r) ? '' : 'out'}`}>
                        <input type="checkbox" checked={isIn(r)} onChange={(e) => setIn(r, e.target.checked)} />
                        <span className={`smart-art ${r.item.kind === 'episode' ? 'wide' : ''}`}>{art ? <img src={art} alt="" loading="lazy" /> : <Icon name="film" size={16} />}</span>
                        <span className="grow">
                          <span className="smart-title">
                            {r.item.kind === 'episode' ? `${episodeLabel(r.item)} · ${r.item.title}` : `${r.item.title}${r.item.year ? ` (${r.item.year})` : ''}`}
                          </span>
                          <span className="muted small smart-why">
                            {r.word ? (
                              <>
                                “{r.word}” in the {fieldName[r.field ?? ''] ?? r.field}
                              </>
                            ) : (
                              'Added by hand'
                            )}
                            {r.word && pinned.includes(r.item.id) && ' · added by hand'}
                            {r.item.overview && ` · ${r.item.overview}`}
                          </span>
                        </span>
                      </label>
                    )
                  })}
              </div>
            )
          })}
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          Unticked titles stay out even after new episodes come in. To add one the words don&rsquo;t find, use the <Icon name="plus" size={12} /> button on
          any episode or movie and pick this playlist. New matching episodes join after each library scan.
        </p>

        {error && <div className="form-error">{error}</div>}
        <div className="actions end">
          <button type="button" className="btn btn-glass" onClick={() => onClose()}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving…' : playlist ? 'Save' : 'Create smart playlist'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
