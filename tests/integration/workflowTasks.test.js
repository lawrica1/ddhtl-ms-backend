/**
 * Integration tests — Survey Workflow Tasks API.
 * Covers: list, create, get, update, delete.
 */
const request = require('supertest');
const mongoose = require('mongoose');
const app = require('../../app');
const { makeToken } = require('../helpers/authHelper');
const WorkflowTask = require('../../models/WorkflowTask');
const LandTitle = require('../../models/LandTitleDeclaration');

const { token: adminToken } = makeToken({ role: 'admin', institution: 'land_tenure' });
const { token: clerkToken } = makeToken({ role: 'verifier', institution: 'land_tenure' });
const { token: archivistToken } = makeToken({ role: 'field_agent', institution: 'land_tenure' });

const BASE = '/api/survey-tasks';

let testTitleId;

beforeAll(async () => {
  // Create a land title to attach tasks to
  const rec = await LandTitle.create({
    titleNumber: `TF-TASK-${Date.now()}`,
    ownerName: 'Task Owner',
    ownerNIN: 'CM-TASK-NIN-001',
    surfaceArea: 800,
    locationDescription: 'Survey test plot',
    arrondissement: 'Buea Urban',
    region: 'South West',
    landUseClassification: 'agricultural',
    registrationDate: new Date(),
    landType: 'communal',
    acquisitionMode: 'direct_application',
    createdBy: new mongoose.Types.ObjectId(),
  });
  testTitleId = String(rec._id);
});

afterAll(async () => {
  if (mongoose.connection.readyState !== 1) return; // already disconnected by global teardown
  await LandTitle.findByIdAndDelete(testTitleId);
  await WorkflowTask.deleteMany({ titleId: testTitleId });
});

describe('GET /api/survey-tasks', () => {
  it('returns 401 without token', async () => {
    const res = await request(app).get(BASE);
    expect(res.status).toBe(401);
  });

  it('returns paginated list for authenticated users', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('data');
    expect(res.body).toHaveProperty('total');
    expect(Array.isArray(res.body.data)).toBe(true);
  });

  it('archivist can list tasks', async () => {
    const res = await request(app)
      .get(BASE)
      .set('Authorization', `Bearer ${archivistToken}`);
    expect(res.status).toBe(200);
  });
});

describe('POST /api/survey-tasks — create', () => {
  it('returns 401 without token', async () => {
    const res = await request(app).post(BASE).send({ titleId: testTitleId, taskType: 'site_plan' });
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid taskType', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'invalid_type' });
    expect(res.status).toBe(400);
  });

  it('returns 400 when titleId is missing', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ taskType: 'partitioning' });
    expect(res.status).toBe(400);
  });

  it('creates a partitioning task successfully', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'partitioning', areaToPartition: 200, notes: 'Split northern section' });
    expect(res.status).toBe(201);
    expect(res.body.taskType).toBe('partitioning');
    expect(res.body.status).toBe('pending');
    expect(res.body.areaToPartition).toBe(200);
  });

  it('creates a site_plan task successfully', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'site_plan' });
    expect(res.status).toBe(201);
    expect(res.body.taskType).toBe('site_plan');
  });

  it('returns 404 for non-existent titleId', async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: fakeId, taskType: 'demarcation' });
    expect(res.status).toBe(404);
  });

  it('archivist cannot create tasks (requires clerk or admin)', async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${archivistToken}`)
      .send({ titleId: testTitleId, taskType: 'site_plan' });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/survey-tasks/:id — get one', () => {
  let taskId;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'reestablishment' });
    taskId = res.body._id;
  });

  it('returns 404 for unknown task', async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .get(`${BASE}/${fakeId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(404);
  });

  it('returns the task with populated references', async () => {
    const res = await request(app)
      .get(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body._id).toBe(taskId);
    expect(res.body.taskType).toBe('reestablishment');
    expect(res.body.titleId).toBeDefined();
  });
});

describe('PUT /api/survey-tasks/:id — update', () => {
  let taskId;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'demarcation' });
    taskId = res.body._id;
  });

  it('updates status to in_progress', async () => {
    const res = await request(app)
      .put(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'in_progress', surveyorName: 'Mr. SURVEYOR TEST' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('in_progress');
    expect(res.body.surveyorName).toBe('Mr. SURVEYOR TEST');
  });

  it('updates boundaryCoordinates', async () => {
    const coords = [
      { fromBeacon: 'A1', bearing: 90, distance: 15, toBeacon: 'A2', x: 500, y: 600 },
      { fromBeacon: 'A2', bearing: 180, distance: 15, toBeacon: 'A3', x: 515, y: 600 },
    ];
    const res = await request(app)
      .put(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ boundaryCoordinates: coords });
    expect(res.status).toBe(200);
    expect(res.body.boundaryCoordinates.length).toBe(2);
    expect(res.body.boundaryCoordinates[0].fromBeacon).toBe('A1');
  });

  it('rejects invalid status value', async () => {
    const res = await request(app)
      .put(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'flying' });
    expect(res.status).toBe(400);
  });
});

describe('DELETE /api/survey-tasks/:id', () => {
  let taskId;

  beforeAll(async () => {
    const res = await request(app)
      .post(BASE)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ titleId: testTitleId, taskType: 'block_plan' });
    taskId = res.body._id;
  });

  it('returns 403 for non-admin', async () => {
    const res = await request(app)
      .delete(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${clerkToken}`);
    expect(res.status).toBe(403);
  });

  it('admin can delete a pending task', async () => {
    const res = await request(app)
      .delete(`${BASE}/${taskId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/deleted/i);
  });
});
