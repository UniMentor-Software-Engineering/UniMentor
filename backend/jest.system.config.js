// System tests (npm run test:system): a real browser drives the real frontend against the
// real API and PostgreSQL. They need TEST_DATABASE_URL, Chrome and ports 3000 and 5500 free,
// so they are kept apart from the normal suite (npm test).
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/system/**/*.test.js'],
  testTimeout: 30000,
  // puppeteer-core leaves an internal pipe open after the browser closes (reported by
  // --detectOpenHandles at its import); the browser, both servers and the pool are closed in afterAll.
  forceExit: true,
};
