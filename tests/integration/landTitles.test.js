/**
 * Integration tests — Land Titles API.
 * Covers: create, search, get, update (including separation of duties),
 * parcelNumber optional, new fields, chain-of-title.
 */
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const {
  seedTestUsers,
  adminToken, clerkToken, archivistToken,
  creatorToken, validatorToken,
  CREATOR_ID,
} = require('../helpers/authHelper');
const LandTitle = require('../../models/LandTitleDeclaration');

const BASE = '/api/land-titles';

const validTitle = () => ({
  titleNumber: `TF-TEST-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  ownerName: 'Jean-Paul Mbarga',
  ownerNIN: 'CM-NIN-00112233',
  surfaceArea: 500,
  locationDescription: 'Plot near the market',
  arrondissement: 'Buea',
  region: 'South West',
  landUseClassification: 'residential',
  registrationDate: '2024-01-15',
  landType: 'communal',
  acquisitionMode: 'direct_application',
});

describe('POST /api/land-titles — create', () => {
  it('returns 401 without auth token', async () => {
    const res = await request(app).post(BASE).send(validTitle());
    expect(res.status).toBe(401);
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ titleNumber: 'TF-INCOMPLETE' });
    expect(res.status).toBe(400);
  });

  it('creates a land title without parcelNumber (optional field)', async () => {
    const payload = validTitle();
    delete payload.parcelNumber;
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send(payload);
    expect(res.status).toBe(201);
    expect(res.body.parcelNumber == null).toBe(true);
    await LandTitle.findByIdAndDelete(res.body._id);
  });

  it('creates a land title with new fields', async () => {
    const payload = {
      ...validTitle(),
      alternateId: 'PASSPORT-AB123456',
      ownerNationality: 'Cameroonian',
      boundaryDescription: 'Bounded by road to north and stream to south',
      boundaryCoordinates: [
        { fromBeacon: 'B1', bearing: 45, distance: 20, toBeacon: 'B2', x: 100, y: 200 },
      ],
    };
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send(payload);
    expect(res.status).toBe(201);
    expect(res.body.alternateId).toBe('PASSPORT-AB123456');
    expect(res.body.ownerNationality).toBe('Cameroonian');
    await LandTitle.findByIdAndDelete(res.body._id);
  });

  it('rejects duplicate titleNumber with 409', async () => {
    const num = `TF-DUP-${Date.now()}`;
    const r1 = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ ...validTitle(), titleNumber: num });
    expect(r1.status).toBe(201);

    const r2 = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ ...validTitle(), titleNumber: num });
    expect(r2.status).toBe(409);

    await LandTitle.findByIdAndDelete(r1.body._id);
  });

  it('allows two records with null parcelNumber (sparse index)', async () => {
    const ts = Date.now();
    const r1 = await request(app).post(BASE).set('Authorization', `Bearer ${adminToken()}`).send({ ...validTitle(), titleNumber: `TF-NULL-A-${ts}` });
    const r2 = await request(app).post(BASE).set('Authorization', `Bearer ${adminToken()}`).send({ ...validTitle(), titleNumber: `TF-NULL-B-${ts}` });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    await LandTitle.findByIdAndDelete(r1.body._id);
    await LandTitle.findByIdAndDelete(r2.body._id);
  });

  it('blocks direct_application for owners born after 1974-07-04', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ ...validTitle(), ownerBirthDate: '1990-01-01', acquisitionMode: 'direct_application' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/1974/);
  });
});

describe('GET /api/land-titles — search', () => {
  let createdId;
  const titleNum = `TF-SEARCH-${Date.now()}`;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ ...validTitle(), titleNumber: titleNum, ownerName: 'Alice Ngom' });
    createdId = res.body._id;
  });

  afterAll(async () => {
    await LandTitle.findByIdAndDelete(createdId);
  });

  it('returns 401 without token', async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it('returns paginated results', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .query({ limit: 5, page: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('data');
    expect(res.body).toHaveProperty('total');
    expect(res.body).toHaveProperty('page');
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('finds by titleNumber', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .query({ titleNumber: titleNum });
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].titleNumber).toBe(titleNum);
  });
});

describe('GET /api/land-titles/:id — get one', () => {
  let createdId;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send(validTitle());
    createdId = res.body._id;
  });

  afterAll(async () => {
    await LandTitle.findByIdAndDelete(createdId);
  });

  it('returns 404 for non-existent id', async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .get(`${BASE}/${fakeId}`)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(404);
  });

  it('returns the decrypted record', async () => {
    const res = await request(app)
      .get(`${BASE}/${createdId}`)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(createdId);
    expect(res.body.ownerName).toBeDefined();
    // ownerNIN decrypted — not colon-delimited hex
    expect(res.body.ownerNIN).not.toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
  });
});

describe('PUT /api/land-titles/:id — update + separation of duties', () => {
  let titleId;

  beforeAll(async () => {
    const rec = await LandTitle.create({
      titleNumber: `TF-SOD-${Date.now()}`,
      ownerName: 'Test SOD Owner',
      ownerNIN: 'CM-SOD-NIN-0001',
      surfaceArea: 300,
      locationDescription: 'Test location',
      arrondissement: 'Buea',
      region: 'South West',
      landUseClassification: 'commercial',
      registrationDate: new Date(),
      landType: 'communal',
      acquisitionMode: 'direct_application',
      imageUrl: 'https://res.cloudinary.com/fake/image.jpg',
      htrValidated: false,
      createdBy: CREATOR_ID,
    });
    titleId = String(rec._id);
  });

  afterAll(async () => {
    await LandTitle.findByIdAndDelete(titleId);
  });

  it('returns 403 when same user tries to validate their own scan (separation of duties)', async () => {
    const res = await request(app)
      .put(`${BASE}/${titleId}`)
      .set('Authorization', `Bearer ${creatorToken()}`)
      .send({ htrValidated: true });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/separation of duties/i);
  });

  it('allows a different user to validate the scan', async () => {
    const res = await request(app)
      .put(`${BASE}/${titleId}`)
      .set('Authorization', `Bearer ${validatorToken()}`)
      .send({ htrValidated: true });
    expect(res.status).toBe(200);
    expect(res.body.htrValidated).toBe(true);
  });

  it('updates new fields (boundaryDescription, alternateId)', async () => {
    const res = await request(app)
      .put(`${BASE}/${titleId}`)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ boundaryDescription: 'North: road, South: stream', alternateId: 'VOTER-V99887766' });
    expect(res.status).toBe(200);
    expect(res.body.boundaryDescription).toBe('North: road, South: stream');
    expect(res.body.alternateId).toBe('VOTER-V99887766');
  });

  it('updates currentStatus to surveyed', async () => {
    const res = await request(app)
      .put(`${BASE}/${titleId}`)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ currentStatus: 'surveyed' });
    expect(res.status).toBe(200);
    expect(res.body.currentStatus).toBe('surveyed');
  });

  it('rejects invalid currentStatus', async () => {
    const res = await request(app)
      .put(`${BASE}/${titleId}`)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ currentStatus: 'totally_invalid' });
    expect(res.status).not.toBe(200);
  });
});

describe('GET /api/land-titles/:id/history — chain of title', () => {
  let titleId;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send(validTitle());
    titleId = res.body._id;
  });

  afterAll(async () => {
    await LandTitle.findByIdAndDelete(titleId);
  });

  it('returns initial history entry after creation', async () => {
    const res = await request(app)
      .get(`${BASE}/${titleId}/history`)
      .set('Authorization', `Bearer ${adminToken()}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThanOrEqual(1);
    expect(res.body[0].transferType).toBe('initial');
  });
});
