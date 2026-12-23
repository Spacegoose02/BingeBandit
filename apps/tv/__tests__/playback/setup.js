/* eslint-env jest */
// Native modules the player uses, replaced for Node. Everything that talks
// to the server (api.ts, fetch) is real.

jest.mock('@react-native-async-storage/async-storage', () => {
  const data = new Map()
  const api = {
    getItem: async (k) => (data.has(k) ? data.get(k) : null),
    setItem: async (k, v) => {
      data.set(k, String(v))
    },
    removeItem: async (k) => {
      data.delete(k)
    },
    multiGet: async (keys) => keys.map((k) => [k, data.has(k) ? data.get(k) : null]),
    multiSet: async (pairs) => pairs.forEach(([k, v]) => data.set(k, String(v))),
    multiRemove: async (keys) => keys.forEach((k) => data.delete(k)),
    getAllKeys: async () => [...data.keys()],
    clear: async () => data.clear(),
  }
  return { __esModule: true, default: api, ...api }
})

jest.mock('@react-native-community/netinfo', () => require('@react-native-community/netinfo/jest/netinfo-mock.js'))

jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default)

// ExoPlayer stand-in: the tests read the props the player gives it (the
// source above all) and call its callbacks the way ExoPlayer would.
jest.mock('react-native-video', () => {
  const React = require('react')
  const { View } = require('react-native')
  const Video = React.forwardRef(function Video(props, ref) {
    React.useImperativeHandle(ref, () => ({
      seek: (t) => props.__seeks?.push(t),
      pause: () => undefined,
      resume: () => undefined,
      presentFullscreenPlayer: () => undefined,
      dismissFullscreenPlayer: () => undefined,
    }))
    return React.createElement(View, { testID: 'video' })
  })
  return {
    __esModule: true,
    default: Video,
    SelectedTrackType: { SYSTEM: 'system', DISABLED: 'disabled', TITLE: 'title', LANGUAGE: 'language', INDEX: 'index' },
    ResizeMode: { NONE: 'none', CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch' },
  }
})

// Answers from the server land outside act(); React's warning about that is noise here.
const consoleError = console.error
console.error = (...args) => {
  if (typeof args[0] === 'string' && args[0].includes('not wrapped in act(')) return
  consoleError(...args)
}
