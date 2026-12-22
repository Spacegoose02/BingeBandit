// The TV app's player against a real BingeBandit server playing generated
// videos (testing/playback-server.js). Needs Go and ffmpeg.
module.exports = {
  preset: 'react-native',
  testMatch: ['<rootDir>/__tests__/playback/**/*.test.tsx'],
  setupFiles: ['<rootDir>/__tests__/playback/setup.js'],
  globalSetup: '<rootDir>/__tests__/playback/global-setup.js',
  globalTeardown: '<rootDir>/__tests__/playback/global-teardown.js',
  // The server harness is plain Node, shared with the web app's tests.
  transformIgnorePatterns: ['node_modules/(?!((jest-)?react-native|@react-native(-community)?)/)', '/testing/playback-server\\.js$'],
  testTimeout: 60000,
  maxWorkers: 1,
}
