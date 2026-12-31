/**
 * =========================================================================
 * SCRIPT NẠP BẢN DỊCH TIẾNG ANH ĐÃ DUYỆT (translation_en) CHO BỘ SƯU TẬP medicines
 * - Mặc định chạy DRY-RUN (không ghi vào Database).
 * - Chỉ ghi khi truyền cờ `--apply`.
 * - CHỈ ghi duy nhất trường `translation_en` bằng `$set`, tuyệt đối KHÔNG sửa/xóa dữ liệu gốc.
 * - CHỈ nạp những mục có `translation_en.status === 'APPROVED'` và có `reviewedBy`.
 * - Ví dụ:
 *   node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_draft.json
 *   node scripts/import-medicine-translations.js --file scripts/data/medicine_translation_en_approved.json --apply
 * =========================================================================
 */

const fs = require('fs');
const path = require('path');

const OBJECT_ID_REGEX = /^[0-9a-fA-F]{24}$/;
const DEMO_UNREVIEWED_MARKER = 'DEMO-UNREVIEWED';
const ALLOWED_TRANSLATION_FIELDS = [
  'name',
  'active_ingredient',
  'cong_dung',
  'cach_dung',
  'chong_chi_dinh',
  'tac_dung_phu',
  'canh_bao',
];

/**
 * Chuẩn hóa chuỗi đầu vào tùy chọn (giữ nguyên chuỗi rỗng nếu chưa có dữ liệu gốc).
 */
function normalizeOptionalText(val) {
  return typeof val === 'string' ? val.trim() : '';
}

/**
 * Tạo payload `translation_en` hợp lệ để ghi vào DB.
 * Trả về `{ ok: true, payload }` nếu đủ điều kiện APPROVED, ngược lại trả `{ ok: false, reason }`.
 */
function buildApprovedTranslationPayload(item) {
  if (!item || typeof item !== 'object') {
    return { ok: false, reason: 'Mục không hợp lệ (không phải object)' };
  }

  const tr = item.translation_en;
  if (!tr || typeof tr !== 'object') {
    return { ok: false, reason: 'Thiếu trường translation_en' };
  }

  if (tr.status !== 'APPROVED') {
    return {
      ok: false,
      reason: `Bỏ qua vì trạng thái là '${tr.status || 'MISSING'}' (chỉ nạp APPROVED)`,
    };
  }

  const reviewedBy = normalizeOptionalText(tr.reviewedBy);
  if (!reviewedBy) {
    return {
      ok: false,
      reason: 'Mục APPROVED bắt buộc phải có thông tin người duyệt (reviewedBy)',
    };
  }

  const id = typeof item._id === 'string' ? item._id.trim() : '';
  if (!OBJECT_ID_REGEX.test(id)) {
    return {
      ok: false,
      reason: `Mã _id không hợp lệ (cần ObjectId 24 ký tự hex): '${id}'`,
    };
  }

  let reviewedAt = null;
  if (tr.reviewedAt) {
    const parsedDate = new Date(tr.reviewedAt);
    if (Number.isNaN(parsedDate.getTime())) {
      return {
        ok: false,
        reason: `Thời điểm duyệt (reviewedAt) không hợp lệ: '${tr.reviewedAt}'`,
      };
    }
    reviewedAt = parsedDate;
  } else {
    reviewedAt = new Date();
  }

  const payload = {
    status: 'APPROVED',
    reviewedBy,
    reviewedAt,
  };

  for (const field of ALLOWED_TRANSLATION_FIELDS) {
    const cleaned = normalizeOptionalText(tr[field]);
    if (cleaned) {
      payload[field] = cleaned;
    }
  }

  // Không cho phép nạp bản dịch rỗng hoàn toàn không có trường nội dung nào
  const hasAnyContent = ALLOWED_TRANSLATION_FIELDS.some((field) => Boolean(payload[field]));
  if (!hasAnyContent) {
    return {
      ok: false,
      reason: 'Mục APPROVED không có trường nội dung tiếng Anh nào để nạp',
    };
  }

  return { ok: true, id, payload };
}

/**
 * Tạo payload `translation_en` hợp lệ cho chế độ DEMO đồ án (cờ `--demo`).
 * Chỉ nhận các mục `status === 'DRAFT'`, gắn rõ `reviewedBy = 'DEMO-UNREVIEWED'`
 * và tuyệt đối không ghi đè mục đã `APPROVED` hay `REJECTED`.
 */
function buildDemoTranslationPayload(item) {
  if (!item || typeof item !== 'object') {
    return { ok: false, reason: 'Mục không hợp lệ (không phải object)' };
  }

  const tr = item.translation_en;
  if (!tr || typeof tr !== 'object') {
    return { ok: false, reason: 'Thiếu trường translation_en' };
  }

  if (tr.status !== 'DRAFT') {
    return {
      ok: false,
      reason: `Bỏ qua ở chế độ --demo vì trạng thái là '${tr.status || 'MISSING'}' (chỉ nạp DRAFT, không ghi đè APPROVED/REJECTED)`,
    };
  }

  const id = typeof item._id === 'string' ? item._id.trim() : '';
  if (!OBJECT_ID_REGEX.test(id)) {
    return {
      ok: false,
      reason: `Mã _id không hợp lệ (cần ObjectId 24 ký tự hex): '${id}'`,
    };
  }

  const payload = {
    status: 'DRAFT',
    reviewedBy: DEMO_UNREVIEWED_MARKER,
    reviewedAt: new Date(),
  };

  for (const field of ALLOWED_TRANSLATION_FIELDS) {
    const cleaned = normalizeOptionalText(tr[field]);
    if (cleaned) {
      payload[field] = cleaned;
    }
  }

  const hasAnyContent = ALLOWED_TRANSLATION_FIELDS.some((field) => Boolean(payload[field]));
  if (!hasAnyContent) {
    return {
      ok: false,
      reason: 'Mục DRAFT không có trường nội dung tiếng Anh nào để nạp demo',
    };
  }

  return { ok: true, id, payload };
}

/**
 * Trích xuất tên server (host) an toàn từ MongoDB URI, tuyệt đối không in tài khoản/mật khẩu.
 */
function extractSafeDbHost(uri) {
  if (!uri || typeof uri !== 'string') return '(chưa cấu hình)';
  try {
    const withoutScheme = uri.replace(/^mongodb(?:\+srv)?:\/\//i, '');
    const afterAuth = withoutScheme.includes('@')
      ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
      : withoutScheme;
    const hostPart = afterAuth.split('/')[0].split('?')[0];
    return hostPart || '(không xác định)';
  } catch {
    return '(không xác định)';
  }
}

/**
 * Lập kế hoạch nạp (không tác động Database) từ mảng items hoặc object `{ items: [...] }`.
 * - Mặc định (`demo: false`): chỉ nạp mục `APPROVED` có `reviewedBy`.
 * - Khi `demo: true`: chỉ nạp mục `DRAFT` và gắn `reviewedBy = 'DEMO-UNREVIEWED'`.
 */
function planTranslationImport(rawJson, options = {}) {
  const isDemo = Boolean(options.demo);
  const items = Array.isArray(rawJson)
    ? rawJson
    : Array.isArray(rawJson?.items)
    ? rawJson.items
    : null;

  if (!items) {
    throw new Error('Định dạng JSON không hợp lệ: cần mảng hoặc object có thuộc tính "items".');
  }

  const toUpdate = [];
  const skipped = [];
  const seenIds = new Set();

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const label = item?.sku || item?._id || `index:${i}`;
    const res = isDemo
      ? buildDemoTranslationPayload(item)
      : buildApprovedTranslationPayload(item);

    if (!res.ok) {
      skipped.push({ index: i, label, status: item?.translation_en?.status || 'MISSING', reason: res.reason });
      continue;
    }

    if (seenIds.has(res.id)) {
      skipped.push({
        index: i,
        label,
        status: 'DUPLICATE',
        reason: `Bỏ qua vì trùng lặp _id trong cùng file: ${res.id}`,
      });
      continue;
    }

    seenIds.add(res.id);
    toUpdate.push({
      id: res.id,
      sku: item.sku || '',
      name: item.originalNameVi || item.name || '',
      // CHỈ cập nhật duy nhất nhánh translation_en, tuyệt đối không ghi đè trường khác
      updateDoc: { $set: { translation_en: res.payload } },
    });
  }

  return {
    mode: isDemo ? 'DEMO' : 'APPROVED_ONLY',
    total: items.length,
    approvedCount: toUpdate.length,
    skippedCount: skipped.length,
    toUpdate,
    skipped,
  };
}

/**
 * Thực thi kế hoạch lên MongoDB collection (hoặc chỉ mô phỏng nếu apply === false).
 * Ở chế độ DEMO, luôn thêm điều kiện `$nin: ['APPROVED', 'REJECTED']` ngay trong filter
 * để đảm bảo không bao giờ ghi đè bản dịch đã duyệt hoặc đã từ chối có sẵn trong DB.
 */
async function executeTranslationPlan(collection, plan, options = {}) {
  const apply = Boolean(options.apply);
  const { ObjectId } = options;
  const isDemo = plan.mode === 'DEMO';

  const summary = {
    mode: apply ? 'APPLY' : 'DRY_RUN',
    total: plan.total,
    approvedCount: plan.approvedCount,
    skippedCount: plan.skippedCount,
    updatedCount: 0,
    skippedProtectedIds: [],
    notFoundIds: [],
  };

  if (!apply) {
    return summary;
  }

  for (const entry of plan.toUpdate) {
    const filterId = ObjectId ? new ObjectId(entry.id) : entry.id;
    const filter = isDemo
      ? {
          _id: filterId,
          'translation_en.status': { $nin: ['APPROVED', 'REJECTED'] },
        }
      : { _id: filterId };

    const result = await collection.updateOne(filter, entry.updateDoc);
    if (!result || result.matchedCount === 0) {
      // Phân biệt bản ghi bị khóa bảo vệ (APPROVED/REJECTED trong DB) với bản ghi không tồn tại
      if (isDemo && typeof collection.findOne === 'function') {
        const existing = await collection.findOne(
          { _id: filterId },
          { projection: { 'translation_en.status': 1 } },
        );
        const existingStatus = existing?.translation_en?.status;
        if (existingStatus === 'APPROVED' || existingStatus === 'REJECTED') {
          summary.skippedProtectedIds.push(entry.id);
          continue;
        }
      }
      summary.notFoundIds.push(entry.id);
    } else {
      summary.updatedCount += 1;
    }
  }

  return summary;
}

/**
 * Phân tích đối số dòng lệnh đơn giản (mặc định apply = false / DRY-RUN).
 */
function parseCliArgs(argv) {
  const args = {
    file: path.resolve(__dirname, 'data/medicine_translation_en_draft.json'),
    apply: false,
    demo: false,
    uriEnv: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--apply') {
      args.apply = true;
    } else if (token === '--demo') {
      args.demo = true;
    } else if (token === '--dry-run') {
      args.apply = false;
    } else if (token === '--uri-env' && argv[i + 1]) {
      args.uriEnv = argv[i + 1].trim();
      i += 1;
    } else if (token.startsWith('--uri-env=')) {
      args.uriEnv = token.slice('--uri-env='.length).trim();
    } else if (token === '--file' && argv[i + 1]) {
      args.file = path.resolve(process.cwd(), argv[i + 1]);
      i += 1;
    } else if (token.startsWith('--file=')) {
      args.file = path.resolve(process.cwd(), token.slice('--file='.length));
    }
  }
  return args;
}

/**
 * Chọn biến môi trường MongoDB URI ưu tiên đúng DB của inventory-service (`MONGODB_INVENTORY_URI`).
 * Nếu truyền `--uri-env <TEN_BIEN>` thì chỉ đọc đúng biến đó (fail-closed nếu rỗng).
 */
function resolveMongoConnection(env = process.env, uriEnvOverride = '') {
  const candidateKeys = uriEnvOverride
    ? [uriEnvOverride]
    : ['MONGODB_INVENTORY_URI', 'INVENTORY_MONGO_URI', 'INVENTORY_DB_URI', 'MONGODB_URI', 'MONGO_URI'];

  const uriEnvKey = candidateKeys.find((k) => env[k] && String(env[k]).trim().startsWith('mongodb'));
  const uri = uriEnvKey ? String(env[uriEnvKey]).trim() : '';
  const dbName =
    env.INVENTORY_DB_NAME ||
    (uri ? (uri.replace(/^mongodb(?:\+srv)?:\/\/[^/]+\/?/i, '').split('?')[0] || undefined) : undefined) ||
    env.MONGODB_DB_NAME ||
    env.MONGO_DB_NAME ||
    undefined;

  return { uriEnvKey: uriEnvKey || candidateKeys[0], uri, dbName };
}

async function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);

  if (!fs.existsSync(args.file)) {
    throw new Error(`Không tìm thấy file JSON đầu vào: ${args.file}`);
  }

  // Nạp biến môi trường để in thông tin DB & server an toàn cả ở chế độ dry-run
  require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
  const { uriEnvKey, uri, dbName } = resolveMongoConnection(process.env, args.uriEnv);

  const rawContent = fs.readFileSync(args.file, 'utf8');
  const parsed = JSON.parse(rawContent);
  const plan = planTranslationImport(parsed, { demo: args.demo });

  console.log(`📄 File: ${args.file}`);
  console.log(`🔑 Env URI: ${uriEnvKey}`);
  console.log(`🗄️  Database: ${dbName || '(mặc định từ URI)'} | Server: ${extractSafeDbHost(uri)}`);
  console.log(
    `🧭 Chế độ: ${args.apply ? 'APPLY (GHI DB - CHỈ trường translation_en)' : 'DRY-RUN (CHỈ MÔ PHỎNG, KHÔNG GHI DB)'} | Nguồn: ${args.demo ? `DEMO (DRAFT -> reviewedBy='${DEMO_UNREVIEWED_MARKER}')` : 'APPROVED_ONLY'}`,
  );
  console.log(`📊 Tổng số mục: ${plan.total} | Hợp lệ để nạp: ${plan.approvedCount} | Bỏ qua: ${plan.skippedCount}`);

  if (plan.skipped.length > 0) {
    console.log('\n--- Danh sách bỏ qua ---');
    for (const s of plan.skipped) {
      console.log(`  - [${s.status}] ${s.label}: ${s.reason}`);
    }
  }

  if (plan.toUpdate.length > 0) {
    console.log(`\n--- Danh sách mục ${args.demo ? 'DEMO DRAFT' : 'APPROVED'} sẽ cập nhật ($set.translation_en) ---`);
    for (const u of plan.toUpdate) {
      console.log(`  - ${u.id} (${u.sku || 'no-sku'}) | ${u.name}`);
    }
  }

  if (!args.apply) {
    console.log('\n✅ Hoàn tất DRY-RUN. Không có thay đổi nào được ghi vào Database.');
    console.log(
      args.demo
        ? '💡 Để nạp thực tế bản DEMO đồ án, chạy lại kèm cờ --demo --apply.'
        : '💡 Để nạp thực tế các mục APPROVED sau khi dược sĩ duyệt, chạy lại kèm cờ --apply.',
    );
    return;
  }

  if (plan.toUpdate.length === 0) {
    console.log('\nℹ️ Không có mục hợp lệ nào để ghi. Kết thúc an toàn (không mở kết nối DB).');
    return;
  }

  const { MongoClient, ObjectId } = require('mongodb');
  if (!uri) {
    throw new Error(`Thiếu biến môi trường ${uriEnvKey} để kết nối Database.`);
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const collection = client.db(dbName).collection('medicines');
    const summary = await executeTranslationPlan(collection, plan, { apply: true, ObjectId });

    console.log(`\n✅ Đã cập nhật thành công: ${summary.updatedCount}/${summary.approvedCount} thuốc (chỉ trường translation_en).`);
    if (summary.skippedProtectedIds.length > 0) {
      console.log(`🛡️ Bỏ qua ${summary.skippedProtectedIds.length} thuốc đã có trạng thái APPROVED/REJECTED trong DB: ${summary.skippedProtectedIds.join(', ')}`);
    }
    if (summary.notFoundIds.length > 0) {
      console.log(`⚠️ Không tìm thấy trong DB (${summary.notFoundIds.length}): ${summary.notFoundIds.join(', ')}`);
    }
    console.log('🔁 Nhớ xóa cache Redis (`medicines:list:*`, `medicines:infinite-scroll:*`) hoặc chờ TTL 2-10 phút để giao diện EN nhận dữ liệu mới.');
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error('❌ Lỗi khi chạy import-medicine-translations:', err.message);
    process.exit(1);
  });
}

module.exports = {
  DEMO_UNREVIEWED_MARKER,
  ALLOWED_TRANSLATION_FIELDS,
  buildApprovedTranslationPayload,
  buildDemoTranslationPayload,
  extractSafeDbHost,
  resolveMongoConnection,
  planTranslationImport,
  executeTranslationPlan,
  parseCliArgs,
};
