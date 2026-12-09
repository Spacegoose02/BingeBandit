import { createContext, useContext } from 'react'

/** A screen on the navigation stack. The TV Back button pops it. */
export type Route =
  | { name: 'home' }
  | { name: 'details'; id: number }
  | { name: 'collection'; id: number }
  | { name: 'row'; query: string; title: string } // a built-in row's See all (Recently Added, Top Rated…): GET /api/rows?<query>
  | { name: 'person'; person: string } // a cast or crew member's titles, by name
  | { name: 'player'; id: number; start?: number; together?: string; offline?: boolean } // together: a Watch Together room to join; offline: play the downloaded copy
  | { name: 'downloads' } // phones: the downloaded titles, also reachable with no connection
  | { name: 'live'; channelId: number }
  | { name: 'trailer'; url: string; title: string }
  | { name: 'youtube'; id: string; title: string } // a Discover video or a title's YouTube trailer, played through the server
  | { name: 'multiview'; channels: number[] } // Sports Multi-View: up to four channels at once
  | { name: 'cast'; id?: number; start?: number; session?: string } // play on a TV in the house (phones)
  | { name: 'music' } // Now Playing: the music player

export interface Nav {
  push: (r: Route) => void
  replace: (r: Route) => void
  back: () => void
}

/** Where a row's "See all" poster goes: its collection, or every title of a built-in row. */
export function seeAll(nav: Nav, row: { title: string; collectionId?: number; seeAll?: string }): (() => void) | undefined {
  if (row.collectionId) return () => nav.push({ name: 'collection', id: row.collectionId! })
  if (row.seeAll) return () => nav.push({ name: 'row', query: row.seeAll!, title: row.title })
  return undefined
}

export const NavContext = createContext<Nav>({ push: () => {}, replace: () => {}, back: () => {} })

export function useNav() {
  return useContext(NavContext)
}

/**
 * Lets the current screen take the Back button first (e.g. to close a menu).
 * The function returns true when it handled Back.
 */
export const backInterceptor: { current: (() => boolean) | null } = { current: null }

/**
 * Home's turn at Back, once nothing is left on the stack: it goes to the Home
 * tab and up to the menu before Back can leave the app. Kept apart from
 * backInterceptor because Home stays mounted under the player, which sets that one.
 */
export const homeBack: { current: (() => boolean) | null } = { current: null }

/**
 * Set by the movie player while it is paused, so coming back to the app after
 * a long time away (the screensaver came on) doesn't start over on Home.
 */
export const holdOnReturn: { current: boolean } = { current: false }

/** Switches Home to its Live TV guide (set by Home, which sits under the live player). */
export const showLiveGuide: { current: (() => void) | null } = { current: null }

/**
 * Screens under the top one stay mounted (hidden), so Back returns to the
 * same scroll position. Each screen learns whether it is on top, and how many
 * times it has come back to the top, to refresh what may have changed.
 */
export interface ScreenState {
  active: boolean
  returns: number
}

export const ScreenContext = createContext<ScreenState>({ active: true, returns: 0 })

export function useScreen() {
  return useContext(ScreenContext)
}

export interface FocusTarget {
  requestTVFocus?: () => void
}

/**
 * Focusable controls report here as they take focus, so Back can put focus
 * back on the last one. Kept apart from ScreenContext so it never changes and
 * never redraws every card.
 */
export const FocusMemoryContext = createContext<(view: FocusTarget | null) => void>(() => {})

/**
 * Opens the options for a title (holding OK on a card, or a long tap):
 * play, go to the show, mark watched, watchlist, playlists and more.
 */
/** Emitted (DeviceEventEmitter) after a favorite is added or removed, so the Favorites tab reloads. */
export const favoritesChanged = 'favoritesChanged'

/** Emitted after a title is taken off Continue Watching, so Home reloads. */
export const continueChanged = 'continueChanged'

export interface ItemMenuOptions {
  /** The card is on Continue Watching or On Deck: offer to take it off. */
  inContinue?: boolean
}

export const ItemMenuContext = createContext<(item: import('./types').Item, opts?: ItemMenuOptions) => void>(() => {})

/** Where a title's Trailer button goes: its own trailer file first (movies),
 *  else its YouTube trailer from the metadata (movies and shows), played
 *  through the server. Undefined when it has neither. */
export function trailerRoute(
  it: { title: string; trailer?: string },
  files?: { url: string }[],
): Route | undefined {
  if (files?.length) return { name: 'trailer', url: files[0].url, title: it.title }
  if (it.trailer) return { name: 'youtube', id: it.trailer, title: `Trailer · ${it.title}` }
  return undefined
}
