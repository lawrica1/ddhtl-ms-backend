const { apiLimiter, loginLimiter } = require('../../utils/rateLimiter');

describe('Rate Limiter', () => {
  it('should export apiLimiter and loginLimiter', () => {
    expect(apiLimiter).toBeDefined();
    expect(loginLimiter).toBeDefined();
  });

  it('should create valid Express middleware functions', () => {
    expect(typeof apiLimiter).toBe('function');
    expect(apiLimiter.length).toBe(3); // Express middleware: (req, res, next)
    expect(typeof loginLimiter).toBe('function');
    expect(loginLimiter.length).toBe(3);
  });
});
