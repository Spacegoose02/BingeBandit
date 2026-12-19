import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, img } from '../api'
import { useAuth } from '../auth'
import { PersonCard, PosterCard } from '../components/Cards'
import { AddToPlaylist, FavoriteButton, WatchlistButton } from '../components/AddToPlaylist'
import { EditItem } from '../components/EditItem'
import { MatchDialog } from '../components/MatchDialog'
import { DeleteDialog } from '../components/DeleteItem'
import { locationPath, MoveDialog, type ItemLocation } from '../components/MoveItem'
import { MetaLine } from '../components/Hero'
import { RecommendButton } from '../components/Recommend'
import { KidsApproveButton } from '../components/KidsApprove'
import { CastButton } from '../components/Cast'
import { MissingSeasons, RequestRow } from '../components/RequestKit'
import { ReportProblemButton } from '../components/ReportProblem'
import { Icon } from '../components/Icon'
import { Modal } from '../components/Modal'
import { Row } from '../components/Row'
import { ThumbsButtons } from '../components/Thumbs'
import { useApi, useDocumentTitle } from '../hooks'
import { channelLabel, episodeLabel, fileSummary, formatBytes, formatClock, formatRuntime, languageName, progressFraction, THEATER_NOTE } from '../format'
import { isMediaKind, type ExternalRatings, type Item, type ItemDetail, type MediaFile } from '../types'
import { MediaItemView } from './MediaItem'
import { DetailSkeleton } from '../components/Skeleton'

export default function ItemPage() {
  const { id } = useParams()
  const { data, error, reload } = useApi<ItemDetail>(`/api/items/${id}`)
  useDocumentTitle(data?.item.title)
  if (error) return <div className="page"><div className="empty">{error}</div></div>
  if (!data) return <DetailSkeleton />
  if (isMediaKind(data.item.kind)) return <MediaItemView key={id} detail={data} reload={reload} />
  return <ItemView key={id} detail={data} reload={reload} />
}

function ItemView({ detail, reload }: { detail: ItemDetail; reload: () => void }) {
  const { item, files = [], children = [], show, season, upNext, collections = [], canDownload, trailers = [] } = detail
  const { user } = useAuth()
  const nav = useNavigate()
  const [fileIdx, setFileIdx] = useState(0)
  const [trailer, setTrailer] = useState(false)
  const [busy, setBusy] = useState(false)
  const [dialog, setDialog] = useState<null | 'edit' | 'match' | 'move' | 'delete'>(null)
  const [note, setNote] = useState('')
  // A movie's path shows with its file; a show's folder is shown here.
  const { data: where, reload: reloadWhere } = useApi<ItemLocation>(user?.isAdmin && item.kind === 'show' ? locationPath(item.id) : null)
  const file: MediaFile | undefined = files[fileIdx]

  const backdrop = img(item.backdrop || show?.backdrop || item.showBackdrop, 'original')
  const poster = img(item.kind === 'episode' ? season?.poster || show?.poster : item.poster || show?.poster, 'w500')
  const playable = item.kind === 'movie' || item.kind === 'episode'
  const resumeAt = item.watch.position > 15 ? Math.floor(item.watch.position) : 0
  const fileQuery = file && files.length > 1 ? `file=${file.id}` : ''

  const play = (fromStart = false) => {
    const q = [fileQuery, !fromStart && resumeAt ? `t=${resumeAt}` : ''].filter(Boolean).join('&')
    nav(`/play/${item.id}${q ? `?${q}` : ''}`)
  }

  const toggleWatched = async () => {
    const fullyWatched = playable ? item.watch.watched : !!item.childCount && !item.unwatchedCount
    await api.post(`/api/items/${item.id}/${fullyWatched ? 'unwatched' : 'watched'}`)
    reload()
  }

  const refresh = async () => {
    setBusy(true)
    try {
      await api.post(`/api/admin/items/${item.id}/refresh`)
      reload()
    } catch (e) {
      alert((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const detectMarkers = async () => {
    await api.post(`/api/admin/items/${item.id}/detect-markers`).catch((e) => alert(e.message))
    alert(item.kind === 'movie'
      ? 'Looking for the end credits in the background. It takes a few seconds; play the movie afterwards to see the Skip Credits button.'
      : 'Detecting intros and credits in the background. It takes a few seconds per episode; open an episode afterwards to see the results.')
  }

  const watchedNow = playable ? item.watch.watched : !!item.childCount && !item.unwatchedCount
  const cast = (item.kind === 'season' || item.kind === 'episode' ? show?.credits : item.credits) ?? []
  const directors = cast.filter((c) => c.kind === 'crew')

  return (
    <div className="detail">
      {backdrop && <div className="detail-backdrop" style={{ backgroundImage: `url(${backdrop})` }} />}
      <div className="detail-shade" />
      <div className="detail-content">
        <div className="detail-main">
          <div className={`detail-poster ${item.kind === 'episode' ? 'is-episode' : ''}`}>
            {item.kind === 'episode' && img(item.backdrop, 'w780') ? (
              <img src={img(item.backdrop, 'w780')} alt="" />
            ) : poster ? (
              <img src={poster} alt="" />
            ) : (
              <div className="poster-fallback">{item.title}</div>
            )}
          </div>
          <div className="detail-info">
            {(item.kind === 'season' || item.kind === 'episode') && show && (
              <div className="crumbs">
                <Link to={`/item/${show.id}`}>{show.title}</Link>
                {item.kind === 'episode' && season && (
                  <>
                    <Icon name="next" size={14} />
                    <Link to={`/item/${season.id}`}>{season.title}</Link>
                  </>
                )}
              </div>
            )}
            {item.logo && item.kind !== 'season' && item.kind !== 'episode' ? (
              <img className="detail-logo" src={img(item.logo, 'w500')} alt={item.title} />
            ) : (
              <h1 className="detail-title">
                {item.kind === 'episode' && <span className="ep-label">{episodeLabel(item)}</span>}
                {item.title}
              </h1>
            )}
            {user?.isAdmin && item.unmatched && (
              <button className="pill warn unmatched-pill" onClick={() => setDialog('match')} title="Fix match">
                Unmatched
              </button>
            )}
            <MetaLine item={item} />
            {item.theaterCopy && <p className="theater-note">{THEATER_NOTE}</p>}
            {detail.externalRatings && <ExternalScores r={detail.externalRatings} />}
            {item.tagline && <p className="tagline">{item.tagline}</p>}

            <div className="actions">
              {playable && (
                <button className="btn btn-primary" onClick={() => play()} disabled={!file}>
                  <Icon name="play" fill size={18} />
                  {resumeAt ? `Resume from ${formatClock(resumeAt)}` : 'Play'}
                </button>
              )}
              {playable && resumeAt > 0 && (
                <button className="btn btn-glass" onClick={() => play(true)}>
                  <Icon name="replay10" size={18} /> From start
                </button>
              )}
              {playable && <CastButton itemId={item.id} fileId={file?.id} start={resumeAt} disabled={!file} />}
              {item.kind === 'show' && upNext && (
                <Link className="btn btn-primary" to={`/play/${upNext.id}${upNext.watch.position > 15 ? `?t=${Math.floor(upNext.watch.position)}` : ''}`}>
                  <Icon name="play" fill size={18} />
                  {upNext.watch.position > 15 ? 'Resume' : 'Play'} {episodeLabel(upNext)}
                </Link>
              )}
              {(item.trailer || trailers.length > 0) && (
                <button className="btn btn-glass" onClick={() => setTrailer(true)}>
                  <Icon name="film" size={18} /> Trailer
                </button>
              )}
              <button className="btn btn-glass icon-only" onClick={toggleWatched} title={watchedNow ? 'Mark unwatched' : 'Mark watched'}>
                <Icon name="check" size={18} className={watchedNow ? 'accent' : ''} />
              </button>
              {(item.kind === 'movie' || item.kind === 'show') && <WatchlistButton item={item} onChange={reload} />}
              {(item.kind === 'movie' || item.kind === 'show' || item.kind === 'episode') && <FavoriteButton item={item} onChange={reload} />}
              <AddToPlaylist item={item} />
              {(item.kind === 'movie' || item.kind === 'show') && <ThumbsButtons item={item} rating={detail.myRating ?? 0} />}
              {(item.kind === 'movie' || item.kind === 'show') && <RecommendButton item={item} />}
              {(item.kind === 'movie' || item.kind === 'show') && <KidsApproveButton item={item} />}
              {(item.kind === 'movie' || item.kind === 'episode') && <ReportProblemButton item={item} />}
              {canDownload && file && (
                <a className="btn btn-glass icon-only" href={`/api/files/${file.id}/direct?download=1`} download title="Download original file">
                  <Icon name="download" size={18} />
                </a>
              )}
              {user?.isAdmin && (
                <button className="btn btn-glass icon-only" onClick={() => setDialog('edit')} title="Edit details and artwork">
                  <Icon name="edit" size={18} />
                </button>
              )}
              {user?.isAdmin && (item.kind === 'movie' || item.kind === 'show') && (
                <button className="btn btn-glass icon-only" onClick={() => setDialog('match')} title="Fix match">
                  <Icon name="search" size={18} />
                </button>
              )}
              {user?.isAdmin && (item.kind === 'movie' || item.kind === 'show') && (
                <button className="btn btn-glass icon-only" onClick={() => setDialog('move')} title="Move to another library">
                  <Icon name="folder" size={18} />
                </button>
              )}
              {user?.isAdmin && (item.kind === 'show' || item.kind === 'season' || item.kind === 'movie') && (
                <button className="btn btn-glass icon-only" onClick={detectMarkers} title="Detect intros and credits now">
                  <Icon name="activity" size={18} />
                </button>
              )}
              {user?.isAdmin && item.kind !== 'season' && (
                <button className="btn btn-glass icon-only" onClick={refresh} disabled={busy} title="Refresh metadata">
                  <Icon name="refresh" size={18} className={busy ? 'spin' : ''} />
                </button>
              )}
              {user?.isAdmin && (
                <button className="btn btn-glass icon-only danger" onClick={() => setDialog('delete')} title="Delete from server">
                  <Icon name="trash" size={18} />
                </button>
              )}
            </div>
            {playable && progressFraction(item) > 0 && (
              <div className="progress inline">
                <div style={{ width: `${progressFraction(item) * 100}%` }} />
              </div>
            )}

            {item.overview && <p className="overview">{item.overview}</p>}

            <dl className="facts">
              {directors.length > 0 && (
                <>
                  <dt>{directors[0].role === 'Creator' ? 'Created by' : 'Directed by'}</dt>
                  <dd>{directors.filter((d) => d.role === directors[0].role).map((d) => d.name).join(', ')}</dd>
                </>
              )}
              {item.studio && (
                <>
                  <dt>{item.kind === 'show' ? 'Network' : 'Studio'}</dt>
                  <dd>{item.studio}</dd>
                </>
              )}
              {item.releaseDate && (
                <>
                  <dt>{item.kind === 'show' ? 'First aired' : 'Released'}</dt>
                  <dd>{new Date(item.releaseDate + 'T00:00:00').toLocaleDateString(undefined, { dateStyle: 'long' })}</dd>
                </>
              )}
            </dl>

            {note && <p className="muted small">{note}</p>}
            {where && where.location.paths.length > 0 && (
              <div className="file-info">
                <div className="track-line">
                  <span className="muted">In {where.location.library}</span>
                </div>
                {where.location.paths.map((p) => (
                  <div key={p} className="track-line path" title={p}>{p}</div>
                ))}
              </div>
            )}
            {file && <FileInfo files={files} index={fileIdx} onChange={setFileIdx} admin={!!user?.isAdmin} />}
          </div>
        </div>

        {item.kind === 'show' && children.length > 0 && (
          <Row title="Seasons">
            {children.map((s) => (
              <PosterCard key={s.id} item={s} />
            ))}
          </Row>
        )}

        {item.kind === 'show' && item.tmdbId ? <MissingSeasons tmdbId={item.tmdbId} /> : null}

        {item.kind === 'season' && <EpisodeList episodes={children} />}

        {cast.filter((c) => c.kind === 'cast').length > 0 && (
          <Row title="Cast & Crew">
            {cast.map((c, i) => (
              <PersonCard key={`${c.name}-${i}`} name={c.name} role={c.role} photo={c.photo} />
            ))}
          </Row>
        )}

        {collections.map(({ collection, items }) => (
          <Row
            key={collection.id}
            title={collection.name}
            to={`/collection/${collection.id}`}
          >
            {items.map((m) => (
              <PosterCard key={m.id} item={m} />
            ))}
          </Row>
        ))}

        {(item.kind === 'movie' || item.kind === 'show') && <MoreLikeThis id={item.id} />}

        {(item.kind === 'movie' || item.kind === 'show') && item.tmdbId ? (
          <RequestRow title="Like this, not here yet" path={`/api/requests/similar/${item.kind}/${item.tmdbId}`} libraryId={item.libraryId} />
        ) : null}
      </div>

      {dialog === 'edit' && (
        <EditItem
          item={item}
          collectionNames={detail.collectionNames ?? []}
          markers={detail.markers}
          onClose={() => setDialog(null)}
          onChanged={reload}
          onSaved={() => {
            setDialog(null)
            reload()
          }}
        />
      )}
      {dialog === 'match' && (
        <MatchDialog
          item={item}
          tvdb={detail.tvdbId ? { id: detail.tvdbId, order: detail.tvdbOrder ?? '' } : undefined}
          onClose={() => setDialog(null)}
          onMatched={(kept) => {
            setDialog(null)
            // Matching a movie to one already in the library merged the two.
            if (kept && kept !== item.id) nav(`/item/${kept}`, { replace: true })
            else reload()
          }}
        />
      )}

      {dialog === 'delete' && (
        <DeleteDialog
          item={item}
          onClose={() => setDialog(null)}
          onDeleted={async () => {
            // Back to the season or show it was in, if that's still there.
            for (const id of [season?.id, show?.id]) {
              if (!id) continue
              try {
                await api.get(`/api/items/${id}`)
                nav(`/item/${id}`, { replace: true })
                return
              } catch {
                // gone with it
              }
            }
            nav(`/library/${item.libraryId}`, { replace: true })
          }}
        />
      )}

      {dialog === 'move' && (
        <MoveDialog
          item={item}
          onClose={() => setDialog(null)}
          onMoved={(msg) => {
            setDialog(null)
            setNote(msg)
            reload()
            reloadWhere()
          }}
        />
      )}

      {trailer && trailers.length > 0 && (
        <Modal title={`${item.title} — Trailer`} onClose={() => setTrailer(false)} wide>
          {/* The movie's own trailer file, before the YouTube one. */}
          <div className="video-embed">
            <video src={trailers[0].url} controls autoPlay playsInline />
          </div>
        </Modal>
      )}
      {trailer && !trailers.length && item.trailer && (
        <Modal title={`${item.title} — Trailer`} onClose={() => setTrailer(false)} wide>
          <div className="video-embed">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${item.trailer}?autoplay=1&rel=0`}
              title="Trailer"
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
            />
          </div>
        </Modal>
      )}
    </div>
  )
}

function FileInfo({ files, index, onChange, admin }: { files: MediaFile[]; index: number; onChange: (i: number) => void; admin: boolean }) {
  const f = files[index]
  const audio = f.streams.filter((s) => s.type === 'audio')
  const subs = f.streams.filter((s) => s.type === 'subtitle')
  return (
    <div className="file-info">
      {files.length > 1 && (
        <label className="select-label">
          Version
          <select value={index} onChange={(e) => onChange(Number(e.target.value))}>
            {files.map((x, i) => (
              <option key={x.id} value={i}>{fileSummary(x)} · {formatBytes(x.size)}{x.theaterCopy ? ' · Theater copy' : ''}</option>
            ))}
          </select>
        </label>
      )}
      <div className="chips">
        <span className="chip strong">{fileSummary(f)}</span>
        {f.theaterCopy && <span className="chip theater-chip">Theater copy</span>}
        {f.bitDepth > 8 && <span className="chip">{f.bitDepth}-bit</span>}
        <span className="chip">{f.container.toUpperCase()}</span>
        <span className="chip">{formatBytes(f.size)}</span>
        {f.duration > 0 && <span className="chip">{formatRuntime(Math.round(f.duration / 60))}</span>}
      </div>
      {audio.length > 0 && (
        <div className="track-line">
          <span className="muted">Audio</span>
          {audio.map((a) => `${languageName(a.language)} (${a.codec.toUpperCase()} ${channelLabel(a.channels ?? 2)})`).join(' · ')}
        </div>
      )}
      {subs.length > 0 && (
        <div className="track-line">
          <span className="muted">Subtitles</span>
          {subs.map((s) => languageName(s.language) + (s.forced ? ' (forced)' : '')).join(' · ')}
        </div>
      )}
      {admin && <div className="track-line path" title={f.path}>{f.path}</div>}
    </div>
  )
}

function EpisodeList({ episodes }: { episodes: Item[] }) {
  return (
    <section className="episodes">
      <h2>{episodes.length} Episodes</h2>
      {episodes.map((ep) => {
        const still = img(ep.backdrop, 'w500')
        const pct = progressFraction(ep)
        return (
          <div key={ep.id} className="episode">
            <Link to={`/play/${ep.id}${ep.watch.position > 15 ? `?t=${Math.floor(ep.watch.position)}` : ''}`} className="episode-still">
              {still ? <img src={still} alt="" loading="lazy" /> : <div className="poster-fallback">{episodeLabel(ep)}</div>}
              {pct > 0 && (
                <div className="progress">
                  <div style={{ width: `${pct * 100}%` }} />
                </div>
              )}
              {ep.watch.watched && <span className="badge-watched"><Icon name="check" size={14} /></span>}
              <div className="poster-hover"><Icon name="play" fill size={30} /></div>
            </Link>
            <div className="episode-body">
              <Link to={`/item/${ep.id}`} className="episode-title">
                <span className="ep-num">{ep.episodeNumber}.</span> {ep.title}
              </Link>
              <div className="muted small">
                {[formatRuntime(ep.runtime), ep.releaseDate && new Date(ep.releaseDate + 'T00:00:00').toLocaleDateString()].filter(Boolean).join(' · ')}
              </div>
              {ep.overview && <p className="episode-overview">{ep.overview}</p>}
            </div>
          </div>
        )
      })}
    </section>
  )
}

/** IMDb, Rotten Tomatoes and Metacritic scores, each linking to the source when it can. */
function ExternalScores({ r }: { r: ExternalRatings }) {
  const imdb = r.imdbId ? `https://www.imdb.com/title/${r.imdbId}/` : undefined
  return (
    <div className="external-scores">
      {!!r.imdb && (
        <a className="ext-score imdb" href={imdb} target="_blank" rel="noreferrer" title={r.imdbVotes ? `${r.imdbVotes.toLocaleString()} votes` : undefined}>
          <span className="ext-badge">IMDb</span> {r.imdb.toFixed(1)}
        </a>
      )}
      {!!r.rottenTomatoes && (
        <span className="ext-score" title="Rotten Tomatoes critics">
          <span className="ext-badge rt">{r.rottenTomatoes >= 60 ? '🍅' : '🤢'}</span> {r.rottenTomatoes}%
        </span>
      )}
      {!!r.rottenTomatoesAudience && (
        <span className="ext-score" title="Rotten Tomatoes audience">
          <span className="ext-badge rt">🍿</span> {r.rottenTomatoesAudience}%
        </span>
      )}
      {!!r.metacritic && (
        <span className="ext-score" title="Metacritic">
          <span className={`ext-badge mc ${r.metacritic >= 61 ? 'good' : r.metacritic >= 40 ? 'mixed' : 'bad'}`}>{r.metacritic}</span> Metacritic
        </span>
      )}
    </div>
  )
}

/** "More like this": titles on the server like this one (TMDB's picks the
 *  viewer can play, topped up with ones sharing its genres). */
function MoreLikeThis({ id }: { id: number }) {
  const { data } = useApi<Item[]>(`/api/items/${id}/similar`)
  if (!data || data.length === 0) return null
  return (
    <Row title="More like this">
      {data.map((m) => (
        <PosterCard key={m.id} item={m} />
      ))}
    </Row>
  )
}
