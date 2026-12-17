/**
 * Script Khởi tạo 1,000 Users vào MongoDB phục vụ Load Testing thực tế
 * Hệ thống: ABC Pharmacy Platform (WDP301 / SEP490-SE06)
 * 
 * Cách dùng:
 *   cd backend
 *   node scripts/seed-loadtest-1000-users.js          # Tạo 1000 users (an toàn nếu đã tồn tại)
 *   node scripts/seed-loadtest-1000-users.js --force  # Bổ sung user còn thiếu và xuất lại CSV/JSON
 *   node scripts/seed-loadtest-1000-users.js --clean  # Xóa 1000 users test khi cần
 */

const path = require('path');
const fs = require('fs');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { MongoClient, ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');

const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_AUTH_URI = process.env.MONGODB_AUTH_URI || MONGODB_URI;
const MONGODB_USER_URI = process.env.MONGODB_USER_URI || MONGODB_URI;

if (!MONGODB_AUTH_URI && !MONGODB_USER_URI) {
  console.error('❌ MONGODB_URI / MONGODB_AUTH_URI / MONGODB_USER_URI không tìm thấy trong backend/.env');
  process.exit(1);
}

const DEFAULT_PASSWORD = 'Password123@';
const TOTAL_USERS = 1000;
const EMAIL_DOMAIN = 'abcpharmacy.store';

const BRANCHES = [
  { id: '6a2bc52d446f5ecaa1f508bd', name: 'Nhà thuốc ABC Pharmacy - CN1' },
  { id: '6a2bc52d446f5ecaa1f508be', name: 'Nhà thuốc ABC Pharmacy - CN2' },
  { id: '6a2bc52d446f5ecaa1f508bf', name: 'Nhà thuốc ABC Pharmacy - CN3' },
  { id: '6a2bc52d446f5ecaa1f508c0', name: 'Nhà thuốc ABC Pharmacy - CN4' },
  { id: '6a605cf9d6c224e674476e02', name: 'Nhà thuốc ABC Pharmacy Hội An' }
];

// Khởi tạo danh sách tài khoản DB và dữ liệu export cho công cụ load test
function buildUsersData(passwordHash) {
  const users = [];
  const exportData = [];
  const now = new Date();

  for (let i = 1; i <= TOTAL_USERS; i++) {
    const padIndex = String(i).padStart(4, '0');
    const email = `loadtest_user_${padIndex}@${EMAIL_DOMAIN}`;
    // Số điện thoại 10 số duy nhất bắt đầu bằng 0899
    const phone = `0899${String(i).padStart(6, '0')}`;
    const branch = BRANCHES[i % BRANCHES.length];
    // 950 khách hàng (user), 50 dược sĩ (pharmacist)
    const role = i <= 950 ? 'user' : 'pharmacist';
    const fullName = role === 'pharmacist' ? `Dược Sĩ Test ${padIndex}` : `Khách Hàng LoadTest ${padIndex}`;

    users.push({
      _id: new ObjectId(),
      email,
      passwordHash,
      fullName,
      role,
      phone,
      branchId: branch.id,
      branchName: branch.name,
      isActive: true,
      isEmailVerified: true,
      isApproved: 'approved',
      isTwoFactorEnabled: false,
      points: 100,
      accumulatedPoints: 100,
      tier: 'Bronze',
      allergies: [],
      allergicMedicines: [],
      allergicIngredients: [],
      chronicConditions: [],
      createdAt: now,
      updatedAt: now,
      __v: 0
    });

    exportData.push({
      email,
      password: DEFAULT_PASSWORD,
      role,
      phone,
      branchId: branch.id,
      branchName: branch.name
    });
  }

  return { users, exportData };
}

// Ghi danh sách user ra file CSV & JSON để phục vụ load test
function writeExportFiles(exportData) {
  const csvHeader = 'email,password,role,phone,branchId,branchName\n';
  const csvContent = csvHeader + exportData.map(u => `"${u.email}","${u.password}","${u.role}","${u.phone}","${u.branchId}","${u.branchName}"`).join('\n');
  const csvPath = path.join(__dirname, 'loadtest-users.csv');
  const jsonPath = path.join(__dirname, 'loadtest-users.json');

  fs.writeFileSync(csvPath, csvContent, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify(exportData, null, 2), 'utf8');

  console.log(`📁 File CSV export danh sách ${TOTAL_USERS} users: ${csvPath}`);
  console.log(`📁 File JSON export danh sách ${TOTAL_USERS} users: ${jsonPath}`);
}

async function syncUsersToUri(uri, label, { isCleanMode, isForceMode, users, exportData }) {
  const client = new MongoClient(uri);
  try {
    console.log(`⏳ [${label}] Đang kết nối tới MongoDB...`);
    await client.connect();
    const db = client.db();
    const usersCol = db.collection('users');
    console.log(`✅ [${label}] Kết nối thành công tới Database: ${db.databaseName}\n`);

    if (isCleanMode) {
      const deleteResult = await usersCol.deleteMany({ email: { $regex: '^loadtest_user_' } });
      console.log(`✅ [${label}] Đã xóa ${deleteResult.deletedCount} users load test.`);
      return;
    }

    const existing = await usersCol.countDocuments({ email: { $regex: '^loadtest_user_' } });
    if (existing >= TOTAL_USERS && !isForceMode) {
      console.log(`ℹ️ [${label}] Đã có sẵn ${existing} tài khoản load test trong DB — bỏ qua insert.`);
      return;
    }

    const BATCH_SIZE = 500;
    let insertedCount = 0;
    for (let start = 0; start < users.length; start += BATCH_SIZE) {
      const batch = users.slice(start, start + BATCH_SIZE);
      const ops = batch.map(userDoc => ({
        updateOne: {
          filter: { email: userDoc.email },
          update: { $setOnInsert: userDoc },
          upsert: true
        }
      }));
      const res = await usersCol.bulkWrite(ops, { ordered: false });
      insertedCount += res.upsertedCount;
    }
    console.log(`🎉 [${label}] Đồng bộ hoàn tất (thêm mới ${insertedCount} users load test)!`);
  } finally {
    await client.close();
  }
}

async function main() {
  const isCleanMode = process.argv.includes('--clean');
  const isForceMode = process.argv.includes('--force');

  try {
    let users = [];
    let exportData = [];
    if (!isCleanMode) {
      console.log(`🔑 Đang băm mật khẩu chuẩn "${DEFAULT_PASSWORD}" bằng bcrypt (1 lần)...`);
      const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
      const built = buildUsersData(passwordHash);
      users = built.users;
      exportData = built.exportData;
    }

    // Đồng bộ cả 2 DB Auth và User (nếu tách DB riêng) để tránh lệch user khi gọi /api/users/cart
    const targets = [{ uri: MONGODB_AUTH_URI, label: 'AUTH_DB' }];
    if (MONGODB_USER_URI && MONGODB_USER_URI !== MONGODB_AUTH_URI) {
      targets.push({ uri: MONGODB_USER_URI, label: 'USER_DB' });
    }

    for (const target of targets) {
      await syncUsersToUri(target.uri, target.label, { isCleanMode, isForceMode, users, exportData });
    }

    if (!isCleanMode) {
      writeExportFiles(exportData);
      console.log(`👉 Mật khẩu chung của tất cả ${TOTAL_USERS} users: ${DEFAULT_PASSWORD}`);
    }
  } catch (err) {
    console.error('❌ Lỗi:', err);
    process.exitCode = 1;
  }
}

main();
