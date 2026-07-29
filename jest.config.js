module.exports = {
  testEnvironment: 'node',
  setupFilesAfterEnv: ['./tests/helpers/setup.js'],
  testMatch: ['**/tests/**/*.test.js'],
  verbose: true,
  forceExit: true,
  detectOpenHandles: true,
};
