// The parts of the server's types the TV app uses (see web/src/types.ts).

export interface User {
  id: number
  username: string
  isAdmin: boolean
  profileName?: string // set for a profile under an account
  liveTV?: boolean // false when an admin turned Live TV off for this user
  kid?: boolean // gets Approved Movies and Approved Shows: titles a parent approved
}

/** A person in the account's household: the account or one of its profiles. */
export interface Member {
  id: number
  name: string
  isOwner: boolean
  hasPin: boolean
  current: boolean
  avatar?: string
  /** The account opens as this member without asking who's watching. */
  auto?: boolean
}

export interface WatchState {
  position: number
  duration: number
  watched: boolean
  updatedAt: number
}

export interface Item {
  id: number
  kind: 'movie' | 'show' | 'season' | 'episode' | 'artist' | 'album' | 'track'
  title: string
  tmdbId?: number
  sortTitle?: string
  year?: number
  overview?: string
  tagline?: string
  poster?: string
  backdrop?: string
  rating?: number
  contentRating?: string
  genres?: string[]
  runtime?: number
  seasonNumber?: number
  episodeNumber?: number
  showId?: number
  showTitle?: string
  showPoster?: string
  showBackdrop?: string
  childCount?: number
  unwatchedCount?: number
  onWatchlist?: boolean
  favorite?: boolean
  /** Every file is a cam, telesync or telecine recorded in a cinema. */
  theaterCopy?: boolean
  credits?: Credit[] // movies and shows, on the details endpoint
  trailer?: string // movies and shows: a YouTube video key from the metadata
  watch: WatchState
}

/** A cast or crew member's titles the viewer can see, newest first. */
export interface Person {
  name: string
  photo?: string
  titles: { item: Item; role: string; kind: 'cast' | 'crew' }[]
}

/** A cast or crew member on TMDB: who they are and everything they were in, marked with what's here. */
export interface Filmography {
  tmdbId: number
  name: string
  photo?: string
  biography?: string
  birthday?: string
  deathday?: string
  birthplace?: string
  knownFor?: string // TMDB's department: Acting, Directing…
  credits: FilmographyCredit[]
  canRequest: boolean // the viewer may request what isn't here
  whyNoRequests?: string
}

export interface FilmographyCredit extends RequestableTitle {
  releaseDate?: string
  role?: string // who they played, or their job
  crew?: boolean // only behind the camera
  episodes?: number // on a show: how many episodes they were in
}

export interface Credit {
  name: string
  role: string // the character for cast, the job for crew
  kind: 'cast' | 'crew'
  photo?: string
}

export interface MediaFile {
  id: number
  size?: number // bytes
  container: string
  duration: number
  videoCodec: string
  width: number
  height: number
  bitDepth?: number
  hdr: boolean
  audioCodec: string
  audioChannels: number
  streams: import('./tracks').MediaStream[]
}

export interface ItemDetail {
  item: Item
  files?: MediaFile[]
  children?: Item[]
  show?: Item
  season?: Item
  upNext?: Item
  trailers?: { url: string; name: string }[] // movies: trailer files from the movie's folder (item.trailer is the YouTube one)
  collections?: { collection: Collection; items: Item[] }[] // movies and shows: the collections they're in
  canDownload?: boolean // movies and episodes: the viewer may download them (offline downloads, phones)
  quality?: Quality // the best copy's picture and sound (a show's: its best episode); older servers leave it out
  myRating?: number // movies and shows: the viewer's thumbs (-1 not for me, 1 like, 2 love); older servers leave it out
  markers?: Marker[] // movies and episodes: what can be skipped
}

/** A skippable stretch of a movie or episode, in seconds. Recordings can have several ad breaks. */
export interface Marker {
  kind: 'intro' | 'credits' | 'recap' | 'commercial'
  start: number
  end: number
}

/** The skip settings under Account; older servers leave the newer ones out. */
export interface SkipPrefs {
  skipIntro?: SkipMode
  skipCredits?: SkipMode
  skipRecap?: SkipMode
  skipAds?: SkipMode
}
export type SkipMode = 'button' | 'auto' | 'off'

/** A title's best picture and sound, for the 4K · Dolby Vision · Atmos badges. */
export interface Quality {
  resolution?: '4k' | '1080' | '720' | 'sd'
  range?: 'dv' | 'hdr10' | 'hlg' | 'hdr'
  audio?: 'atmos' | 'dtsx' | 'truehd' | 'dtshd' | '7.1' | '5.1'
}

/** A row of titles on Home or a library's Recommended tab. */
export interface HubRow {
  id: string
  title: string
  items: Item[]
  collectionId?: number
  seeAll?: string // a built-in row's query for all its titles: GET /api/rows?<seeAll> (older servers leave it out)
}

export interface HomeData {
  hero: Item[]
  continueWatching: Item[]
  rows: HubRow[]
}

export interface Library {
  id: number
  name: string
  kind: 'movies' | 'shows' | 'music'
  pinned: boolean // in this user's menu and on their Home
  itemCount: number
}

export interface Collection {
  id: number
  name: string
  sortTitle?: string
  overview?: string
  poster?: string
  backdrop?: string
  itemCount: number
  /** How its titles are ordered unless the viewer picks another (see COLLECTION_SORTS). */
  sort?: string
  /** The list it follows, if any; only then is "List order" offered. */
  listUrl?: string
}

export interface GuideProgram {
  id?: number
  title: string
  subtitle?: string
  description?: string
  episode?: string
  category?: string
  /** Every category, comma separated. */
  genres?: string
  /** The year it was made. */
  year?: number
  /** Age rating, such as "TV-14" or "R". */
  rating?: string
  /** Star rating, such as "7.5/10". */
  stars?: string
  start: number
  stop: number
}

export interface LiveChannel {
  id: number
  number: number
  name: string
  logo?: string
  group?: string
  epgId?: string
  favorite: boolean
  now?: GuideProgram
  next?: GuideProgram
}

/** A viewer's own channel category (made on the web). */
export interface ChannelCategory {
  id: number
  name: string
  channelIds: number[]
}

export interface ServerInfo {
  url: string
  name: string
  version: string
  id?: string // older servers don't send one
}

export interface SportsLeague {
  id: string
  name: string
  sport: string
}

export interface SportsTeam {
  league: string
  id: string
  name: string
  shortName: string
  abbr: string
  logo?: string
  color?: string
}

export interface SportsSide extends SportsTeam {
  home: boolean
  score?: string
  winner?: boolean
  record?: string
  /** The score in each period (quarter, inning, half). */
  lines?: string[]
  /** The side's standout player so far, or its probable starter. */
  leader?: SportsLeader
}

export interface SportsLeader {
  name: string
  shortName: string
  position?: string
  /** What they've done: "1 REC, 16 YDS". */
  value?: string
}

export interface SportsGame {
  id: string
  league: string
  /** "Miami Dolphins at Minnesota Vikings", or a race's name. */
  name?: string
  start: string
  state: 'pre' | 'in' | 'post'
  detail: string
  home: SportsSide
  away: SportsSide
  period?: number
  venue?: string
  /** A race's running order (NASCAR), leader first; races have empty home and away. */
  race?: { place: number; name: string; shortName: string; number?: string; winner?: boolean }[]
  broadcasts?: string[]
  mine?: string[]
  /** Live TV channels whose guide shows it. */
  channels?: { id: number; number: number; name: string }[]
}

export interface SportsHome {
  /** This profile's league rows, in its order (leagues it turned off are left out). */
  leagues: SportsLeague[]
  /** Every league the server shows, in this profile's order: for picking teams and rows. */
  allLeagues?: SportsLeague[]
  teams: SportsTeam[]
  games: SportsGame[]
  error?: string
}

/** /api/sports/scores: every league's games on a day. */
export interface SportsDay extends SportsHome {
  date: string
}

/** /api/sports/{league}/games/{id}: one game's box score and the rest. */
export interface SportsSummary {
  game: SportsGame
  stats: { label: string; away: string; home: string }[]
  players: { team: string; title: string; labels: string[]; rows: { name: string; position?: string; stats: string[] }[] }[]
  leaders: { title: string; away?: SportsLeader; home?: SportsLeader }[]
  standings: { title: string; labels: string[]; rows: { id: string; name: string; logo?: string; stats: string[] }[] }[]
}

/** A movie or show someone asked for (one per title; later askers join it). */
export interface TitleRequest {
  id: number
  kind: 'movie' | 'show'
  tmdbId: number
  title: string
  year?: number
  poster?: string
  requestedBy: string
  people: number
  status: 'parent' | 'pending' | 'approved' | 'sent' | 'failed' | 'declined' | 'available'
  mine: boolean
  seasons?: number[]
  /** The library it should land in, and its name; missing leaves it to the fetcher. */
  libraryId?: number
  library?: string
  stage?: 'searching' | 'downloading' | 'importing' | 'waiting'
  /** 0-1 */
  progress?: number
  /** Unix seconds. */
  eta?: number
}

/** A TMDB search result the viewer can request. */
export interface RequestableTitle {
  kind: 'movie' | 'show'
  tmdbId: number
  title: string
  year?: number
  overview?: string
  poster?: string
  itemId?: number
  onServer?: boolean
  request?: TitleRequest
}

/** A Chromecast, Google TV or DLNA TV the server can play on. */
export interface CastDevice {
  id: string
  name: string
  kind: 'chromecast' | 'dlna'
  model?: string
  host: string
}

/** Something the server is playing on a TV; this app is its remote. */
export interface CastSession {
  id: string
  device: CastDevice
  itemId: number
  title: string
  subtitle?: string
  poster?: string
  duration: number
  position: number
  state: 'loading' | 'playing' | 'paused' | 'idle' | 'finished'
  volume: number // 0-1, -1 when unknown
  mode: 'direct' | 'transcode'
  error?: string
}

/** A music track with the file it plays (GET /api/items/{id}/tracks). */
export interface Track {
  item: Item & { studio?: string; parentId?: number }
  file: { fileId: number; duration: number; container: string; audioCodec?: string; size: number }
  album?: string
}
