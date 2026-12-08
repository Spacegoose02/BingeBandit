import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocation, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import { readBack, writeBack } from '../backState'
import { useAuth } from '../auth'
import { CollectionCard, PosterCard } from '../components/Cards'
import { ChartRows } from '../components/ChartRows'
import { CollectionEditor } from '../components/CollectionEditor'
import { Icon } from '../components/Icon'
import { KometaImport } from '../components/KometaImport'
import { RecommendationsEditor } from '../components/RecommendationsEditor'
import { Row } from '../components/Row'
import { useApi, useDocumentTitle } from '../hooks'
import { isVideoLibrary, libraryKinds } from '../libraryKinds'
import { MediaLibraryView } from './MediaLibrary'
import type { Collection, HubRow, Item, Library } from '../types'
import { GridSkeleton, GridPageSkeleton, RowSkeleton } from '../components/Skeleton'

const PAGE = 120
const sorts = [
  ['title', 'Title'],
  ['added', 'Date added'],
  ['release', 'Release date'],
  ['year', 'Year'],
  ['rating', 'Rating'],
] as const

interface Page {
  library: Library
  items: Item[]
  total: number
  collections?: Collection[] // first page only; collections whose mode hides them are left out
  letters?: Letter[] // first page sorted by title: where each letter starts
}

interface Letter {
  letter: string
  offset: number
}

const ratings = [
  ['6', '6+'],
  ['7', '7+'],
  ['8', '8+'],
] as const

interface FilterOptions {
  genres: string[]
  decades: number[]
}

const FILTER_KEYS = ['genre', 'decade', 'rating', 'unwatched'] as const

/** The Library tab's filters as items query parameters ('' when none are set). */
function filterQuery(params: URLSearchParams): string {
  const q = new URLSearchParams()
  const genre = params.get('genre')
  if (genre) q.set('genre', genre)
  const decade = Number(params.get('decade'))
  if (decade > 0) {
    q.set('yearFrom', String(decade))
    q.set('yearTo', String(decade + 9))
  }
  const rating = params.get('rating')
  if (rating) q.set('minRating', rating)
  if (params.get('unwatched') === '1') q.set('unwatched', '1')
  const s = q.toString()
  return s ? `&${s}` : ''
}

const ALPHABET = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']

type Tile = { item: Item } | { collection: Collection }

/**
 * Mixes collections into the titles. Sorted by title they slot in by their
 * sort title (or name), like Plex; any other sort puts them first. A
 * collection that sorts after every loaded title waits until the last page
 * is in.
 */
function tiles(items: Item[], collections: Collection[], sort: string, complete: boolean): Tile[] {
  if (!collections.length) return items.map((item) => ({ item }))
  if (sort !== 'title') return [...collections.map((collection) => ({ collection })), ...items.map((item) => ({ item }))]
  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
  const key = (c: Collection) => c.sortTitle || c.name
  const cols = [...collections].sort((a, b) => byName(key(a), key(b)))
  const out: Tile[] = []
  let c = 0
  for (const item of items) {
    while (c < cols.length && byName(key(cols[c]), item.sortTitle || item.title) <= 0) out.push({ collection: cols[c++] })
    out.push({ item })
  }
  if (complete) while (c < cols.length) out.push({ collection: cols[c++] })
  return out
}

// Keyed by id so switching libraries resets paging and restores that library's sort.
export default function LibraryPage() {
  const { id } = useParams()
  // Music, audiobook and photo libraries have their own page.
  const { data: libraries } = useApi<Library[]>('/api/libraries')
  const lib = libraries?.find((l) => String(l.id) === id)
  if (!libraries) return <GridPageSkeleton />
  if (lib && !isVideoLibrary(lib.kind)) return <MediaLibraryView key={id} library={lib} />
  return <LibraryView key={id} id={id!} />
}

function LibraryView({ id }: { id: string }) {
  const [params, setParams] = useSearchParams()
  const { key } = useLocation()
  // Recommended is the library's front page (Plex's default tab).
  const tab = params.get('tab') === 'collections' ? 'collections' : params.get('tab') === 'library' ? 'library' : 'recommended'
  const [sort, setSort] = useState(() => localStorage.getItem(`bb.sort.${id}`) ?? 'title')
  const [library, setLibrary] = useState<Library | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [collections, setCollections] = useState<Collection[]>([])
  const [total, setTotal] = useState(0)
  const [letters, setLetters] = useState<Letter[]>([])
  const [loading, setLoading] = useState(false)
  const sentinel = useRef<HTMLDivElement>(null)
  const loadingRef = useRef(false)
  useDocumentTitle(library?.name)
  // Filters live in the address, so Back from a title returns to them.
  const filters = filterQuery(params)
  const filterOptions = useApi<FilterOptions>(tab === 'library' ? `/api/libraries/${id}/filters` : null).data
  const setFilter = (k: (typeof FILTER_KEYS)[number], v: string) => {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v)
    else next.delete(k)
    setParams(next, { replace: true })
  }
  const clearFilters = () => {
    const next = new URLSearchParams(params)
    FILTER_KEYS.forEach((k) => next.delete(k))
    setParams(next, { replace: true })
  }

  // Back to this page loads as many titles as were showing, in one go, so
  // the scroll position is there to return to.
  const [restore] = useState(() => ({ sort, filters, count: readBack<number>(key, 'loaded') ?? 0 }))
  useEffect(() => {
    if (items.length) writeBack(key, 'loaded', items.length)
  }, [key, items.length])

  const generation = useRef(0)
  const load = useCallback(
    async (offset: number, limit = PAGE) => {
      // A new first page (another library or sort) always goes ahead, and a
      // page still on its way for the old one is dropped when it lands.
      if (offset === 0) generation.current++
      else if (loadingRef.current) return
      const gen = generation.current
      loadingRef.current = true
      setLoading(true)
      try {
        const page = await api.get<Page>(`/api/libraries/${id}/items?sort=${sort}${filters}&offset=${offset}&limit=${limit}`)
        if (gen !== generation.current) return
        setLibrary(page.library)
        setTotal(page.total)
        setItems((prev) => {
          if (offset === 0) return page.items
          const have = new Set(prev.map((it) => it.id))
          return [...prev, ...page.items.filter((it) => !have.has(it.id))]
        })
        if (offset === 0) {
          setCollections(page.collections ?? [])
          setLetters(page.letters ?? [])
        }
      } finally {
        if (gen === generation.current) {
          loadingRef.current = false
          setLoading(false)
        }
      }
    },
    [id, sort, filters],
  )

  useEffect(() => {
    setItems([])
    load(0, restore.sort === sort && restore.filters === filters ? Math.min(500, Math.max(PAGE, restore.count)) : PAGE)
  }, [load]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const obs = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting && items.length < total) load(items.length)
    }, { rootMargin: '800px' })
    obs.observe(el)
    return () => obs.disconnect()
  }, [items.length, total, load, tab])

  // Jumping to a letter loads every page up to it first, then scrolls there.
  const itemsRef = useRef(items)
  itemsRef.current = items
  const [jumpId, setJumpId] = useState(0) // the title a letter jump scrolls to once it's drawn
  const jumpTo = async (l: Letter) => {
    // A page still loading from scrolling finishes first, instead of the click being dropped.
    for (let i = 0; loadingRef.current && i < 100; i++) await new Promise((r) => setTimeout(r, 100))
    if (loadingRef.current) return
    const gen = generation.current
    let loaded = itemsRef.current
    if (loaded.length <= l.offset) {
      loadingRef.current = true
      setLoading(true)
      try {
        while (loaded.length <= l.offset && loaded.length < total) {
          const page = await api.get<Page>(`/api/libraries/${id}/items?sort=${sort}${filters}&offset=${loaded.length}&limit=500`)
          if (gen !== generation.current || !page.items.length) break
          const have = new Set(loaded.map((it) => it.id))
          loaded = [...loaded, ...page.items.filter((it) => !have.has(it.id))]
        }
        if (gen === generation.current) setItems(loaded)
      } finally {
        loadingRef.current = false
        setLoading(false)
      }
    }
    if (gen !== generation.current) return
    const target = loaded[l.offset]
    if (target) setJumpId(target.id)
  }
  // Scrolls after the jump's pages are drawn. Instant, like Plex: a smooth
  // scroll across a big library lands short while posters load in.
  useEffect(() => {
    if (!jumpId) return
    document.getElementById(`lib-item-${jumpId}`)?.scrollIntoView({ block: 'start' })
    setJumpId(0)
  }, [jumpId])

  const changeSort = (s: string) => {
    localStorage.setItem(`bb.sort.${id}`, s)
    setSort(s)
  }

  // Plex-style A–Z bar on the Library tab when sorted by title.
  const showAZ = tab === 'library' && sort === 'title' && letters.length > 1

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1>{library?.name ?? ' '}</h1>
          <div className="muted">
            {total} {library ? (total === 1 ? libraryKinds[library.kind].one : libraryKinds[library.kind].many) : ''}
          </div>
        </div>
        <div className="segmented">
          <button className={tab === 'recommended' ? 'active' : ''} onClick={() => setParams({}, { replace: true })}>Recommended</button>
          <button className={tab === 'library' ? 'active' : ''} onClick={() => setParams({ tab: 'library' }, { replace: true })}>Library</button>
          <button className={tab === 'collections' ? 'active' : ''} onClick={() => setParams({ tab: 'collections' }, { replace: true })}>
            Collections
          </button>
        </div>
        {tab === 'library' && (
          <label className="select-label">
            Sort
            <select value={sort} onChange={(e) => changeSort(e.target.value)}>
              {sorts.map(([v, label]) => (
                <option key={v} value={v}>{label}</option>
              ))}
            </select>
          </label>
        )}
      </header>
      {tab === 'recommended' && library && <RecommendedTab library={library} />}
      {tab === 'collections' && <CollectionsTab libraryId={Number(id)} libraryKind={library?.kind ?? 'movies'} />}
      {tab === 'library' && (
        <>
          <div className="filter-bar">
            <select aria-label="Genre" value={params.get('genre') ?? ''} onChange={(e) => setFilter('genre', e.target.value)}>
              <option value="">All genres</option>
              {filterOptions?.genres.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <select aria-label="Year" value={params.get('decade') ?? ''} onChange={(e) => setFilter('decade', e.target.value)}>
              <option value="">Any year</option>
              {filterOptions?.decades.map((d) => (
                <option key={d} value={d}>{d}s</option>
              ))}
            </select>
            <select aria-label="Rating" value={params.get('rating') ?? ''} onChange={(e) => setFilter('rating', e.target.value)}>
              <option value="">Any rating</option>
              {ratings.map(([v, label]) => (
                <option key={v} value={v}>Rated {label}</option>
              ))}
            </select>
            <button
              type="button"
              className={`filter-toggle${params.get('unwatched') === '1' ? ' active' : ''}`}
              aria-pressed={params.get('unwatched') === '1'}
              onClick={() => setFilter('unwatched', params.get('unwatched') === '1' ? '' : '1')}
            >
              Unwatched
            </button>
            {filters && (
              <button type="button" className="btn btn-glass btn-sm" onClick={clearFilters}>
                Clear filters
              </button>
            )}
          </div>
          {loading && items.length === 0 && <GridSkeleton />}
          {!loading && items.length === 0 && (
            <div className="empty">
              {filters ? 'Nothing here matches these filters.' : 'This library is empty. Scans can take a few minutes for big folders.'}
            </div>
          )}
          <div className={`poster-grid${showAZ ? ' has-az' : ''}`}>
            {tiles(items, collections, sort, items.length >= total).map((t) =>
              'item' in t ? (
                <PosterCard key={t.item.id} item={t.item} domId={showAZ ? `lib-item-${t.item.id}` : undefined} />
              ) : (
                <CollectionCard
                  key={`c${t.collection.id}`}
                  collection={t.collection}
                  libraryKind={library?.kind}
                  onChanged={() =>
                    // Picks up an edit or a delete without reloading the grid.
                    api
                      .get<Collection[]>(`/api/libraries/${id}/collections`)
                      .then((fresh) => setCollections((cs) => fresh.filter((c) => cs.some((x) => x.id === c.id))), () => undefined)
                  }
                />
              ),
            )}
          </div>
          {showAZ && (
            <nav className="az-bar" aria-label="Jump to letter">
              {ALPHABET.map((ch) => {
                const l = letters.find((x) => x.letter === ch)
                return (
                  <button key={ch} type="button" disabled={!l} onClick={() => l && jumpTo(l)} aria-label={ch === '#' ? 'Numbers and symbols' : ch}>
                    {ch}
                  </button>
                )
              })}
            </nav>
          )}
          <div ref={sentinel} style={{ height: 1 }} />
        </>
      )}
    </div>
  )
}

function CollectionsTab({ libraryId, libraryKind }: { libraryId: number; libraryKind: string }) {
  const { user } = useAuth()
  const { data, reload } = useApi<Collection[]>(`/api/libraries/${libraryId}/collections`)
  const [creating, setCreating] = useState(false)
  const [charts, setCharts] = useState(false)
  const [kometa, setKometa] = useState(false)
  return (
    <>
      {user?.isAdmin && (
        <div className="actions" style={{ marginBottom: 20 }}>
          <button className="btn btn-glass btn-sm" onClick={() => setCreating(true)}>
            <Icon name="plus" size={16} /> New collection
          </button>
          <button className="btn btn-glass btn-sm" onClick={() => setCharts(true)}>
            Add chart rows
          </button>
          <button className="btn btn-glass btn-sm" onClick={() => setKometa(true)}>
            Import Kometa file
          </button>
          <span className="muted small">Add movies from their Edit dialog, or give a collection rules (genre, studio, years or a label) to fill it automatically.</span>
        </div>
      )}
      {data?.length === 0 && <div className="empty">No collections yet. TMDB collections appear here once metadata is fetched.</div>}
      <div className="poster-grid">
        {data?.map((c) => (
          <CollectionCard key={c.id} collection={c} libraryKind={libraryKind} onChanged={reload} />
        ))}
      </div>
      {charts && <ChartRows libraryId={libraryId} libraryKind={libraryKind} onClose={() => setCharts(false)} onSaved={reload} />}
      {kometa && <KometaImport libraryId={libraryId} onClose={() => setKometa(false)} onSaved={reload} />}
      {creating && (
        <CollectionEditor
          libraryId={libraryId}
          libraryKind={libraryKind}
          onClose={() => setCreating(false)}
          onSaved={() => {
            setCreating(false)
            reload()
          }}
        />
      )}
    </>
  )
}

/** The library's front page: its rows, in the order an admin set. */
function RecommendedTab({ library }: { library: Library }) {
  const { user } = useAuth()
  const { data, loading, reload } = useApi<HubRow[]>(`/api/libraries/${library.id}/hubs`)
  const [managing, setManaging] = useState(false)
  const [charts, setCharts] = useState(false)
  // Taken off Continue Watching from a card's menu.
  const [removed, setRemoved] = useState<number[]>([])
  return (
    <>
      {user?.isAdmin && (
        <div className="actions" style={{ marginBottom: 20 }}>
          <button className="btn btn-glass btn-sm" onClick={() => setManaging(true)}>
            <Icon name="sliders" size={16} /> Manage recommendations
          </button>
          <button className="btn btn-glass btn-sm" onClick={() => setCharts(true)}>
            Add chart rows
          </button>
          <span className="muted small">Pick which rows and collections show here, on Home and on Friends' Home.</span>
        </div>
      )}
      {loading && (
        <div className="rows">
          <RowSkeleton />
          <RowSkeleton />
          <RowSkeleton />
        </div>
      )}
      {data?.length === 0 && <div className="empty">Nothing to recommend yet. The Library tab has everything.</div>}
      <div className="library-hubs">
        {data?.map((row) => {
          const cw = row.id === 'continue'
          const items = cw ? row.items.filter((it) => !removed.includes(it.id)) : row.items
          if (!items.length) return null
          return (
            <Row
              key={row.id}
              title={row.title}
              to={row.collectionId ? `/collection/${row.collectionId}` : row.seeAll ? `/rows?${row.seeAll}` : undefined}
            >
              {items.map((it) => (
                <PosterCard key={it.id} item={it} onRemoveFromContinue={cw ? () => setRemoved((r) => [...r, it.id]) : undefined} />
              ))}
            </Row>
          )
        })}
      </div>
      {managing && <RecommendationsEditor library={library} onClose={() => setManaging(false)} onSaved={reload} />}
      {charts && <ChartRows libraryId={library.id} libraryKind={library.kind} onClose={() => setCharts(false)} onSaved={reload} />}
    </>
  )
}
