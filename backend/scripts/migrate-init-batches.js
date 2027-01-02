/**
 * Script Chuẩn Hóa Mã Lô Legacy (INIT-BATCH / INIT-<sku> -> LOT-YYMM-<SKU>-01, 02, 03...)
 *
 * Chế độ mặc định: --dry-run (CHỈ ĐỌC & IN KẾ HOẠCH ĐỔI TÊN, KHÔNG GHI DB)
 * Chế độ thực thi: --apply   (Tự động backup JSON vào .temp/batch-backups rồi mới cập nhật DB)
 *
 * Chạy thử:   node backend/scripts/migrate-init-batches.js --dry-run
 * Thực thi:   node backend/scripts/migrate-init-batches.js --apply
 */

const fs = require('fs');
const path = require('path');
const { MongoClient } = require(path.resolve(__dirname, '../node_modules/mongodb'));

try {
  require(path.resolve(__dirname, '../node_modules/dotenv')).config({
    path: path.resolve(__dirname, '../.env'),
  });
} catch {
  // Bỏ qua nếu môi trường test không nạp dotenv
}

const LEGACY_INIT_REGEX = /^INIT(?:[-_]|$)/i;

function isLegacyInitBatchNo(batchNo) {
  return LEGACY_INIT_REGEX.test(String(batchNo || '').trim());
}

function normalizeSegment(skuOrId) {
  const cleaned = String(skuOrId || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return cleaned || 'MED';
}

function buildSequentialBatchNo(skuOrId, takenSet, refDate) {
  const d =
    refDate && !Number.isNaN(new Date(refDate).getTime())
      ? new Date(refDate)
      : new Date();
  const yy = String(d.getUTCFullYear()).slice(-2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const prefix = `LOT-${yy}${mm}-${normalizeSegment(skuOrId)}-`;

  let seq = 1;
  while (seq < 100000) {
    const candidate = `${prefix}${String(seq).padStart(2, '0')}`;
    if (!takenSet.has(candidate)) {
      takenSet.add(candidate);
      return candidate;
    }
    seq += 1;
  }
  const fallback = `${prefix}${Date.now().toString(36).toUpperCase()}`;
  takenSet.add(fallback);
  return fallback;
}

/**
 * Lập kế hoạch đổi tên các lô INIT-BATCH / INIT-<sku> (hàm thuần để kiểm thử được mà không cần MongoDB).
 */
function planInitBatchRenames({ batches = [], branchInventories = [], medicineSkuMap = new Map() }) {
  const takenByMed = new Map();
  // Theo dõi thêm tập mã lô toàn cục để tránh hai thuốc khác nhau trùng mã (VD cùng prefix ObjectId/SKU)
  const takenGlobal = new Set();
  for (const b of batches) {
    const medKey = String(b.medicineId || '');
    if (!takenByMed.has(medKey)) takenByMed.set(medKey, new Set());
    if (!isLegacyInitBatchNo(b.batchNo)) {
      const upper = String(b.batchNo || '').trim().toUpperCase();
      takenByMed.get(medKey).add(upper);
      takenGlobal.add(upper);
    }
  }
  for (const inv of branchInventories) {
    const medKey = String(inv.medicineId || '');
    if (!takenByMed.has(medKey)) takenByMed.set(medKey, new Set());
    if (!isLegacyInitBatchNo(inv.batchNo)) {
      const upper = String(inv.batchNo || '').trim().toUpperCase();
      takenByMed.get(medKey).add(upper);
      takenGlobal.add(upper);
    }
  }

  const pickSkuHint = (medKey) => {
    const sku = String(medicineSkuMap.get(medKey) || '').trim();
    if (sku && !/^MED[-_]?$/i.test(sku)) return sku;
    // Dùng 6 ký tự cuối của ObjectId (phần counter duy nhất) thay vì 6 ký tự đầu (timestamp giống nhau)
    return medKey.slice(-6);
  };

  const buildUniqueBatchNo = (medKey, refDate) => {
    const hint = pickSkuHint(medKey);
    const medTaken = takenByMed.get(medKey);
    let candidate = buildSequentialBatchNo(hint, medTaken, refDate);
    if (takenGlobal.has(candidate)) {
      // Nếu trùng mã lô của thuốc khác (VD nhiều SKU cùng bắt đầu bằng MED-SALON...), nối 4 ký tự cuối của medicineId
      const uniqueHint = `${normalizeSegment(hint).slice(0, 4)}${medKey.slice(-4).toUpperCase()}`;
      candidate = buildSequentialBatchNo(uniqueHint, takenGlobal, refDate);
      medTaken.add(candidate);
    } else {
      takenGlobal.add(candidate);
    }
    return candidate;
  };

  const renameMap = new Map(); // key: `${medKey}::${branchId}::${oldBatchNo}` -> newBatchNo
  const batchUpdates = [];
  const branchUpdates = [];

  const sortedBatches = [...batches]
    .filter((b) => isLegacyInitBatchNo(b.batchNo))
    .sort((a, b) => new Date(a.mfgDate || a.createdAt || a.expDate || 0) - new Date(b.mfgDate || b.createdAt || b.expDate || 0));

  for (const b of sortedBatches) {
    const medKey = String(b.medicineId || '');
    const branchId = String(b.branchId || 'CENTRAL_WH');
    const oldBatchNo = String(b.batchNo || '').trim();
    if (!takenByMed.has(medKey)) takenByMed.set(medKey, new Set());

    const refDate = b.mfgDate || b.createdAt || b.expDate || new Date();
    const newBatchNo = buildUniqueBatchNo(medKey, refDate);

    renameMap.set(`${medKey}::${branchId}::${oldBatchNo}`, newBatchNo);
    batchUpdates.push({
      _id: b._id,
      medicineId: medKey,
      branchId,
      oldBatchNo,
      newBatchNo,
    });
  }

  const sortedBranchInvs = [...branchInventories]
    .filter((inv) => isLegacyInitBatchNo(inv.batchNo))
    .sort((a, b) => new Date(a.mfgDate || a.createdAt || a.expDate || 0) - new Date(b.mfgDate || b.createdAt || b.expDate || 0));

  for (const inv of sortedBranchInvs) {
    const medKey = String(inv.medicineId || '');
    const branchId = String(inv.branchId || '');
    const oldBatchNo = String(inv.batchNo || '').trim();
    const mapKey = `${medKey}::${branchId}::${oldBatchNo}`;
    let newBatchNo = renameMap.get(mapKey);
    if (!newBatchNo) {
      if (!takenByMed.has(medKey)) takenByMed.set(medKey, new Set());
      const refDate = inv.mfgDate || inv.createdAt || inv.expDate || new Date();
      newBatchNo = buildUniqueBatchNo(medKey, refDate);
      renameMap.set(mapKey, newBatchNo);
    }
    branchUpdates.push({
      _id: inv._id,
      medicineId: medKey,
      branchId,
      oldBatchNo,
      newBatchNo,
    });
  }

  return { batchUpdates, branchUpdates };
}

/**
 * Thực thi migrate mã lô legacy trên MongoDB (mặc định dryRun = true để bảo vệ dữ liệu).
 */
async function migrateInitBatches({ uri, dbName, dryRun = true }) {
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = dbName ? client.db(dbName) : client.db();
    const medCol = db.collection('medicines');
    const batchCol = db.collection('medicinebatches');
    const branchInvCol = db.collection('branch_inventories');

    const [legacyBatches, legacyBranchInvs] = await Promise.all([
      batchCol.find({ batchNo: { $regex: LEGACY_INIT_REGEX } }).toArray(),
      branchInvCol.find({ batchNo: { $regex: LEGACY_INIT_REGEX } }).toArray(),
    ]);

    const affectedMedIds = Array.from(
      new Set([
        ...legacyBatches.map((b) => String(b.medicineId || '')),
        ...legacyBranchInvs.map((inv) => String(inv.medicineId || '')),
      ].filter(Boolean)),
    );

    if (affectedMedIds.length === 0) {
      console.log('✅ Không phát hiện mã lô INIT legacy nào cần chuyển đổi.');
      return { dryRun, batchUpdates: [], branchUpdates: [] };
    }

    const [allAffectedBatches, allAffectedBranchInvs, meds] = await Promise.all([
      batchCol.find({ medicineId: { $in: affectedMedIds } }).toArray(),
      branchInvCol.find({ medicineId: { $in: affectedMedIds } }).toArray(),
      medCol.find({}, { projection: { _id: 1, sku: 1 } }).toArray(),
    ]);

    const medicineSkuMap = new Map(meds.map((m) => [String(m._id), m.sku || '']));
    const plan = planInitBatchRenames({
      batches: allAffectedBatches,
      branchInventories: allAffectedBranchInvs,
      medicineSkuMap,
    });

    console.log(
      `📋 [${dryRun ? 'DRY-RUN' : 'APPLY'}] Kế hoạch chuẩn hóa: ${plan.batchUpdates.length} lô kho tổng, ${plan.branchUpdates.length} lô chi nhánh.`,
    );
    for (const u of plan.batchUpdates.slice(0, 15)) {
      console.log(`  - [medicinebatches] ${u.medicineId} (${u.branchId}): ${u.oldBatchNo} -> ${u.newBatchNo}`);
    }
    for (const u of plan.branchUpdates.slice(0, 15)) {
      console.log(`  - [branch_inventories] ${u.medicineId} (${u.branchId}): ${u.oldBatchNo} -> ${u.newBatchNo}`);
    }

    if (!dryRun) {
      const backupDir = path.resolve(__dirname, '../.temp/batch-backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, `init-batches-${Date.now()}.json`);
      fs.writeFileSync(
        backupFile,
        JSON.stringify({ legacyBatches, legacyBranchInvs, plan }, null, 2),
        'utf8',
      );
      console.log(`💾 Đã sao lưu dữ liệu cũ tại: ${backupFile}`);

      for (const u of plan.batchUpdates) {
        await batchCol.updateOne({ _id: u._id }, { $set: { batchNo: u.newBatchNo } });
      }
      for (const u of plan.branchUpdates) {
        await branchInvCol.updateOne({ _id: u._id }, { $set: { batchNo: u.newBatchNo } });
      }
      console.log('✅ Hoàn tất chuẩn hóa mã lô legacy trên MongoDB.');
    }

    return { dryRun, ...plan };
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  // Ưu tiên MONGODB_INVENTORY_URI (khớp tên biến chuẩn trong .env / Docker) để tránh trỏ nhầm Atlas WDP201
  const uri =
    process.env.MONGODB_INVENTORY_URI ||
    process.env.INVENTORY_MONGO_URI ||
    process.env.MONGODB_URI ||
    process.env.MONGO_URI;
  if (!uri) {
    console.error('❌ Thiếu biến môi trường MONGODB_INVENTORY_URI / INVENTORY_MONGO_URI / MONGODB_URI.');
    process.exit(1);
  }
  const maskedUri = uri.replace(/\/\/[^@]+@/, '//***:***@');
  console.log(`🔌 Kết nối MongoDB đích: ${maskedUri}`);
  migrateInitBatches({ uri, dryRun: !apply }).catch((err) => {
    console.error('❌ Lỗi khi migrate mã lô:', err);
    process.exit(1);
  });
}

module.exports = {
  isLegacyInitBatchNo,
  buildSequentialBatchNo,
  planInitBatchRenames,
  migrateInitBatches,
};
