describe('Auth Controller', () => {
  it('should export all required functions', () => {
    const auth = require('../../controllers/auth.controller');
    expect(auth.login).toBeDefined();
    expect(auth.logout).toBeDefined();
    expect(auth.changePassword).toBeDefined();
    expect(auth.register).toBeDefined();
    expect(auth.forgotPassword).toBeDefined();
    expect(auth.resetPassword).toBeDefined();

    expect(typeof auth.login).toBe('function');
    expect(typeof auth.logout).toBe('function');
    expect(typeof auth.changePassword).toBe('function');
    expect(typeof auth.register).toBe('function');
    expect(typeof auth.forgotPassword).toBe('function');
    expect(typeof auth.resetPassword).toBe('function');
  });

  it('should not export duplicate functions', () => {
    const auth = require('../../controllers/auth.controller');
    const keys = Object.keys(auth);
    const uniqueKeys = new Set(keys);
    expect(keys.length).toBe(uniqueKeys.size);
  });
});
