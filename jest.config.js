module.exports = {
  testEnvironment: 'node',
  setupFiles: ['./tests/helpers/setup.js'],
  testMatch: ['**/tests/**/*.test.js'],
  verbose: true,
  forceExit: true,
  detectOpenHandles: true,
};
