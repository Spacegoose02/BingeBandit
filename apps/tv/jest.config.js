module.exports = {
  preset: 'react-native',
  // The playback tests need a real server (Go and ffmpeg): `npm run test:playback`.
  testPathIgnorePatterns: ['/node_modules/', '/__tests__/playback/'],
}
