const request = require('supertest');
const app = require('../../app');

describe('POST /api/auth/register', () => {
  it('should return 400 when body is empty', async () => {
    const res = await request(app).post('/api/auth/register').send({});
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Validation failed');
  });

  it('should return 400 with missing required fields', async () => {
    const res = await request(app).post('/api/auth/register').send({
      fullName: 'Test User',
    });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  it('should return 400 when body is empty', async () => {
    const res = await request(app).post('/api/auth/login').send({});
    expect(res.status).toBe(400);
  });

  it('should return 400 when password is missing', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: 'test' });
    expect(res.status).toBe(400);
  });
});
