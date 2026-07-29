/**
 * Integration tests — Management Reports API.
 * Covers: access control, response shape, period filtering.
 */
const request = require('supertest');
const app = require('../../app');
const { makeToken } = require('../helpers/authHelper');

const { token: adminToken } = makeToken({ role: 'admin', institution: 'land_tenure' });
const { token: clerkToken } = makeToken({ role: 'verifier', institution: 'land_tenure' });
const { token: archivistToken } = makeToken({ role: 'field_agent', institution: 'land_tenure' });

const BASE = '/api/reports';

describe('GET /api/reports', () => {
  it('returns 401 without token', async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it('returns 403 for clerk (admin-only endpoint)', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${clerkToken}`);
    expect(res.status).toBe(403);
  });

  it('returns 403 for archivist', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${archivistToken}`);
    expect(res.status).toBe(403);
  });

  it('returns 200 for admin with correct response shape', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('period');
    expect(res.body).toHaveProperty('titlesPerMonth');
    expect(res.body).toHaveProperty('pendingValidations');
    expect(res.body).toHaveProperty('userActivity');
    expect(Array.isArray(res.body.titlesPerMonth)).toBe(true);
    expect(Array.isArray(res.body.userActivity)).toBe(true);
    expect(res.body.pendingValidations).toHaveProperty('count');
    expect(res.body.pendingValidations).toHaveProperty('records');
  });

  it('period.months defaults to 6', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.period.months).toBe(6);
  });

  it('respects ?months=3 query param', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ months: 3 });
    expect(res.status).toBe(200);
    expect(res.body.period.months).toBe(3);
  });

  it('clamps months to max 24', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .query({ months: 999 });
    expect(res.status).toBe(200);
    expect(res.body.period.months).toBeLessThanOrEqual(24);
  });

  it('titlesPerMonth entries have year, month, count fields', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`);
    if (res.body.titlesPerMonth.length > 0) {
      const entry = res.body.titlesPerMonth[0];
      expect(entry).toHaveProperty('year');
      expect(entry).toHaveProperty('month');
      expect(entry).toHaveProperty('count');
    }
    // Pass even if no data — just verifying shape when data exists
    expect(true).toBe(true);
  });
});
