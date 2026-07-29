/**
 * Seed script — creates additional test users (Clerk, Archivist) for testing
 * role-specific behavior. Admin account is created separately via seed.js.
 * Run once after setting up the database:
 *   node seed-test-users.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('./models/User');

const TEST_USERS = [
  {
    fullName: 'Test Clerk',
    username: 'clerk1',
    email: 'clerk1@registry.cm',
    password: 'Clerk@1234',
    role: 'verifier',
    institution: 'land_tenure',
    preferredLanguage: 'en',
  },
  {
    fullName: 'Test Archivist',
    username: 'archivist1',
    email: 'archivist1@registry.cm',
    password: 'Archivist@1234',
    role: 'field_agent',
    institution: 'land_tenure',
    preferredLanguage: 'en',
  },
];

async function seed() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to MongoDB');

  for (const user of TEST_USERS) {
    const exists = await User.findOne({ username: user.username });
    if (exists) {
      console.log(`User "${user.username}" already exists. Skipping.`);
      continue;
    }

    const { password, ...rest } = user;
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({ ...rest, passwordHash });
    console.log(`Created user: ${user.username} (${user.role}) / password: ${password}`);
  }

  process.exit(0);
}

seed().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
