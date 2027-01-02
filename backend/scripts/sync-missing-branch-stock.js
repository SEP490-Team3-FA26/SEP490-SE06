/**
 * Script đồng bộ tồn kho chi nhánh bị thiếu từ medicinebatches -> branch_inventories & branch_stock_balances.
 *
 * Chế độ mặc định: --dry-run (CHỈ ĐỌC, KHÔNG GHI DB)
 * Chế độ thực thi: --apply   (Tự động backup JSON trước khi ghi, idempotent tuyệt đối)
 */
const fs = require('fs');
const path = require('path');
const { MongoClient } = require(path.resolve(__dirname, '../node_modules/mongodb'));

try {
  require(path.resolve(__dirname, '../node_modules/dotenv')).config({
    path: path.resolve(__dirname, '../.env'),
  });
} catch {
  // Bỏ qua nếu không có dotenv
}

async function syncMissingBranchStock({ uri, dryRun = true }) {
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db();

  try {
    const batchCol = db.collection('medicinebatches');
    const branchInvCol = db.collection('branch_inventories');
    const balanceCol = db.collection('branch_stock_balances');

    // Chỉ lấy các lô ACTIVE còn tồn > 0 thuộc chi nhánh bán lẻ (không lấy CENTRAL_WH)
    const activeBatches = await batchCol
      .find({
        branchId: { $exists: true, $nin: [null, '', 'CENTRAL_WH'] },
        status: 'ACTIVE',
        stock: { $gt: 0 },
      })
      .toArray();

    const [existingInvs, existingBalances] = await Promise.all([
      branchInvCol.find({}, { projection: { branchId: 1, medicineId: 1, batchNo: 1, stock: 1, status: 1 } }).toArray(),
      balanceCol.find({}, { projection: { branchId: 1, medicineId: 1, totalStock: 1 } }).toArray(),
    ]);

    const invPairSet = new Set(
      existingInvs.map((d) => `${String(d.branchId)}::${String(d.medicineId)}`),
    );
    const invKeySet = new Set(
      existingInvs.map((d) => `${String(d.branchId)}::${String(d.medicineId)}::${String(d.batchNo || '')}`),
    );
    const balKeySet = new Set(
      existingBalances.map((d) => `${String(d.branchId)}::${String(d.medicineId)}`),
    );

    const invInserts = [];
    const activeStockByPair = new Map();
    const now = new Date();

    // Chỉ bù những cặp (branchId, medicineId) hoàn toàn thiếu CẢ branch_inventories lẫn branch_stock_balances
    // để tránh tuyệt đối việc cộng trùng tồn kho với các cặp đã có dữ liệu quản lý riêng.
    for (const b of activeBatches) {
      const branchId = String(b.branchId);
      const medicineId = String(b.medicineId);
      const pairKey = `${branchId}::${medicineId}`;
      if (invPairSet.has(pairKey) || balKeySet.has(pairKey)) continue;

      const batchNo = String(b.batchNo || '').trim();
      if (!batchNo) continue;
      const key = `${pairKey}::${batchNo}`;
      if (!invKeySet.has(key)) {
        invKeySet.add(key);
        const stock = Math.max(0, Number(b.stock || 0));
        invInserts.push({
          branchId,
          medicineId,
          batchNo,
          expDate: b.expDate ? new Date(b.expDate) : new Date('2028-12-31T23:59:59.000Z'),
          stock,
          openedStock: Math.max(0, Number(b.openedStock || 0)),
          importPrice: Math.max(0, Number(b.importPrice || 0)),
          status: 'ACTIVE',
          cabinetLocation: b.cabinetLocation || { cabinet: 'Tủ 1', shelf: 'Ngăn A', bin: 'Khay 1' },
          createdAt: now,
          updatedAt: now,
        });
        activeStockByPair.set(pairKey, (activeStockByPair.get(pairKey) || 0) + stock);
      }
    }

    const balInserts = [];
    for (const [pairKey, totalStock] of activeStockByPair.entries()) {
      if (balKeySet.has(pairKey)) continue;
      const [branchId, medicineId] = pairKey.split('::');
      if (!branchId || !medicineId || branchId === 'CENTRAL_WH') continue;
      balInserts.push({
        branchId,
        medicineId,
        totalStock,
        reservedStock: 0,
        safetyStock: 20,
        status: totalStock === 0 ? 'OUT_OF_STOCK' : totalStock <= 20 ? 'LOW_STOCK' : 'IN_STOCK',
        lastSyncedAt: now,
        createdAt: now,
        updatedAt: now,
      });
    }

    console.log(
      `📋 [${dryRun ? 'DRY-RUN' : 'APPLY'}] Kế hoạch bù đồng bộ chi nhánh: ${invInserts.length} bản ghi branch_inventories, ${balInserts.length} bản ghi branch_stock_balances.`,
    );
    for (const doc of invInserts.slice(0, 10)) {
      console.log(`  + [branch_inventories] ${doc.branchId} | ${doc.medicineId} | ${doc.batchNo} | stock=${doc.stock}`);
    }
    for (const doc of balInserts.slice(0, 10)) {
      console.log(`  + [branch_stock_balances] ${doc.branchId} | ${doc.medicineId} | totalStock=${doc.totalStock} | ${doc.status}`);
    }

    if (!dryRun && (invInserts.length > 0 || balInserts.length > 0)) {
      const backupDir = path.resolve(__dirname, '../.temp/batch-backups');
      fs.mkdirSync(backupDir, { recursive: true });
      const backupFile = path.join(backupDir, `branch-stock-sync-${Date.now()}.json`);
      fs.writeFileSync(backupFile, JSON.stringify({ invInserts, balInserts }, null, 2), 'utf8');
      console.log(`💾 Đã sao lưu kế hoạch insert tại: ${backupFile}`);

      if (invInserts.length > 0) {
        await branchInvCol.insertMany(invInserts, { ordered: false });
      }
      if (balInserts.length > 0) {
        await balanceCol.insertMany(balInserts, { ordered: false });
      }
      console.log('✅ Hoàn tất đồng bộ tồn kho chi nhánh bị thiếu.');
    }

    return { dryRun, invInserts, balInserts };
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  const apply = process.argv.includes('--apply');
  const uri =
    process.env.MONGODB_INVENTORY_URI ||
    process.env.INVENTORY_MONGO_URI ||
    process.env.MONGODB_URI ||
    process.env.MONGO_URI;
  if (!uri) {
    console.error('❌ Thiếu biến môi trường MONGODB_INVENTORY_URI.');
    process.exit(1);
  }
  console.log(`🔌 Kết nối MongoDB đích: ${uri.replace(/\/\/[^@]+@/, '//***:***@')}`);
  syncMissingBranchStock({ uri, dryRun: !apply }).catch((err) => {
    console.error('❌ Lỗi đồng bộ tồn kho chi nhánh:', err);
    process.exit(1);
  });
}

module.exports = { syncMissingBranchStock };
