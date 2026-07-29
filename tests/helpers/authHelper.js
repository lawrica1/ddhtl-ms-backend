/**
 * Auth helper for integration tests.
 *
 * Provides pre-seeded test users and their signed JWT tokens.
 * Call seedTestUsers() in beforeAll — it is idempotent.
 */
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../../models/User');

const ADMIN_ID = new mongoose.Types.ObjectId('aaaaaaaaaaaaaaaaaaaaaaaa');
const CLERK_ID = new mongoose.Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb');
const ARCHIVIST_ID = new mongoose.Types.ObjectId('cccccccccccccccccccccccc');
const CREATOR_ID = new mongoose.Types.ObjectId('dddddddddddddddddddddddd');
const VALIDATOR_ID = new mongoose.Types.ObjectId('eeeeeeeeeeeeeeeeeeeeeeee');

function sign(userId, role, institution) {
  return jwt.sign(
    { userId: String(userId), role, institution },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
}

const adminToken = () => sign(ADMIN_ID, 'admin', 'land_tenure');
const clerkToken = () => sign(CLERK_ID, 'verifier', 'land_tenure');
const archivistToken = () => sign(ARCHIVIST_ID, 'field_agent', 'land_tenure');
const creatorToken = () => sign(CREATOR_ID, 'verifier', 'land_tenure');
const validatorToken = () => sign(VALIDATOR_ID, 'verifier', 'land_tenure');

// Maps role to one of the fixed IDs seeded by seedTestUsers(), so tokens
// minted before the DB is seeded still resolve to a real user document.
function seededUserId(role) {
  if (role === 'admin') return ADMIN_ID;
  if (role === 'field_agent') return ARCHIVIST_ID;
  if (role === 'verifier') return CLERK_ID;
  return null;
}

function makeToken({ role = 'verifier', institution = 'land_tenure', userId } = {}) {
  const id = userId || seededUserId(role) || new mongoose.Types.ObjectId();
  return { token: sign(id, role, institution), userId: String(id) };
}

async function seedTestUsers() {
  const hash = await bcrypt.hash('TestPass123!', 4);
  const users = [
    { _id: ADMIN_ID, username: 'test_admin', email: 'admin@test.local', role: 'admin', institution: 'land_tenure', passwordHash: hash, isActive: true, fullName: 'Test Admin' },
    { _id: CLERK_ID, username: 'test_clerk', email: 'clerk@test.local', role: 'verifier', institution: 'land_tenure', passwordHash: hash, isActive: true, fullName: 'Test Clerk' },
    { _id: ARCHIVIST_ID, username: 'test_archivist', email: 'archivist@test.local', role: 'field_agent', institution: 'land_tenure', passwordHash: hash, isActive: true, fullName: 'Test Archivist' },
    { _id: CREATOR_ID, username: 'test_creator', email: 'creator@test.local', role: 'verifier', institution: 'land_tenure', passwordHash: hash, isActive: true, fullName: 'Test Creator' },
    { _id: VALIDATOR_ID, username: 'test_validator', email: 'validator@test.local', role: 'verifier', institution: 'land_tenure', passwordHash: hash, isActive: true, fullName: 'Test Validator' },
  ];
  for (const u of users) {
    await User.findByIdAndUpdate(u._id, u, { upsert: true, setDefaultsOnInsert: true });
  }
}

module.exports = {
  seedTestUsers,
  makeToken,
  adminToken,
  clerkToken,
  archivistToken,
  creatorToken,
  validatorToken,
  ADMIN_ID,
  CLERK_ID,
  ARCHIVIST_ID,
  CREATOR_ID,
  VALIDATOR_ID,
};
