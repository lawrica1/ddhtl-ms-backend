/**
 * Seed script — creates the initial Admin user account.
 * Run once after setting up the database:
 *   node seed.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '.env') });
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const User = require('./models/User');

const ADMIN = {
  fullName: 'Registry Administrator',
  username: 'admin',
  email: 'admin@registry.cm',
  password: 'Admin@1234',   // Change immediately after first login
  role: 'admin',
  institution: 'land_tenure',
  preferredLanguage: 'en',
};

async function seed() {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('Connected to MongoDB');

  const exists = await User.findOne({ username: ADMIN.username });
  if (exists) {
    console.log(`Admin user "${ADMIN.username}" already exists. Skipping.`);
    process.exit(0);
  }

  const passwordHash = await bcrypt.hash(ADMIN.password, 12);
  await User.create({ ...ADMIN, passwordHash });
  console.log(`✅ Admin account created.`);
  console.log(`   Username: ${ADMIN.username}`);
  console.log(`   Password: ${ADMIN.password}`);
  console.log(`   ⚠️  Change the password immediately after first login.`);
  process.exit(0);
}

seed().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
