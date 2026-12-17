/**
 * Script Đối Soát & Chuẩn Hóa Dữ Liệu Sơ Đồ Kho (Phương án A - An toàn, Idempotent)
 *
 * Chế độ mặc định: --dry-run (CHỈ ĐỌC & IN BÁO CÁO, KHÔNG GHI VÀO DB)
 * Chế độ thực thi: --apply   (Tự động backup JSON vào .temp/warehouse-backups rồi mới ghi DB)
 *
 * Chạy thử:   node backend/scripts/reconcile-warehouse-locations.js --dry-run
 * Thực thi:   node backend/scripts/reconcile-warehouse-locations.js --apply
 */

const fs = require('fs');
const path = require('path');
const { MongoClient } = require(path.resolve(__dirname, '../node_modules/mongodb'));

// Tải biến môi trường từ backend/.env nếu có
try {
  require(path.resolve(__dirname, '../node_modules/dotenv')).config({
    path: path.resolve(__dirname, '../.env'),
  });
} catch {
  // Bỏ qua nếu dotenv không khả dụng trong môi trường test
}

const VALID_MAIN_ZONES = ['A', 'B', 'C', 'D', 'E', 'F'];
const RESERVE_RACKS = ['RES1', 'RES2', 'RES3', 'RES4'];

/**
 * Ánh xạ tên danh mục thuốc về phân khu GSP chuẩn A..F (đồng bộ với warehouse-location.helper.ts)
 */
function resolveCategoryZone(category) {
  const c = (category || '').toLowerCase().trim();
  if (!c) return 'A';
  if (c.includes('kháng sinh') || c.includes('kháng nấm') || c.includes('kháng virus') || c.includes('kháng lao') || c.includes('giun sán') || c.includes('sốt rét')) return 'A';
  if (c.includes('hạ sốt') || c.includes('giảm đau') || c.includes('kháng viêm') || c.includes('ho') || c.includes('hen suyễn') || c.includes('sổ mũi') || c.includes('xịt mũi') || c.includes('viêm xoang') || c.includes('tai mũi họng') || c.includes('hô hấp') || c.includes('dầu nóng') || c.includes('miếng dán')) return 'B';
  if (c.includes('tim mạch') || c.includes('huyết áp') || c.includes('tiểu đường') || c.includes('mỡ máu') || c.includes('chống đông') || c.includes('lợi tiểu') || c.includes('trĩ') || c.includes('thiếu máu') || c.includes('cầm máu')) return 'C';
  if (c.includes('tiêu hóa') || c.includes('tiêu hoá') || c.includes('dạ dày') || c.includes('gan') || c.includes('tiêu chảy') || c.includes('táo bón') || c.includes('probiotic') || c.includes('nhuận tràng') || c.includes('chống nôn')) return 'D';
  if (c.includes('vitamin') || c.includes('chức năng') || c.includes('bổ') || c.includes('dinh dưỡng') || c.includes('da') || c.includes('dị ứng') || c.includes('mụn') || c.includes('sát khuẩn') || c.includes('mỹ phẩm') || c.includes('đề kháng')) return 'E';
  return 'F';
}

/**
 * Tạo danh sách toàn bộ 160 tọa độ ô trống khả dụng trong Khu Dự Trữ (RES1..RES4)
 * và chọn ô ít lô nhất để rải đều, tránh dồn hết vào RES1-T1-B1.
 */
function pickLeastLoadedReserveSlot(reserveCountMap) {
  let bestSlot = { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' };
  let minCount = Infinity;

  // Ưu tiên RES4 -> RES3 -> RES2 -> RES1 để tránh đụng các ô đông đúc ở RES1
  for (const rack of [...RESERVE_RACKS].reverse()) {
    for (let shelf = 1; shelf <= 4; shelf++) {
      for (let bin = 1; bin <= 10; bin++) {
        const key = `${rack}:${shelf}:${bin}`;
        const count = reserveCountMap.get(key) || 0;
        if (count < minCount) {
          minCount = count;
          bestSlot = { zone: 'RESERVE', rack, shelf, bin, slotType: 'RESERVE' };
          if (count === 0) return bestSlot;
        }
      }
    }
  }
  return bestSlot;
}

/**
 * Hàm thuần thực thi logic đối soát sơ đồ kho (dùng chung cho CLI và Unit Test)
 */
async function reconcileWarehouseLocations(db, options = {}) {
  if (!db) {
    throw new Error('Thiếu đối tượng kết nối cơ sở dữ liệu (db) để đối soát sơ đồ kho!');
  }

  const dryRun = options.apply ? false : true;
  const replenish = Boolean(options.replenish);
  const skipStockSync = Boolean(options.skipStockSync);
  const medicinesCol = db.collection('medicines');
  const locationsCol = db.collection('medicinelocations');
  const batchesCol = db.collection('medicinebatches');

  const [medicines, locations, centralBatches] = await Promise.all([
    medicinesCol.find({}).toArray(),
    locationsCol.find({}).toArray(),
    batchesCol.find({ branchId: 'CENTRAL_WH' }).toArray(),
  ]);

  const medMap = new Map(medicines.map((m) => [String(m._id), m]));
  const mainLocations = locations.filter((l) => VALID_MAIN_ZONES.includes(l.zone));
  const reserveLocationDocs = locations.filter((l) => l.zone === 'RESERVE');

  const locByCoord = new Map();
  const locByMedId = new Map();
  for (const loc of mainLocations) {
    const coord = `${loc.zone}:${loc.rack}:${Number(loc.shelf)}:${Number(loc.bin)}`;
    locByCoord.set(coord, loc);
    locByMedId.set(String(loc.medicineId), loc);
  }

  // Đếm mật độ lô hiện tại ở Khu Dự Trữ để phân bổ ô trống hợp lý
  const reserveCountMap = new Map();
  for (const b of centralBatches) {
    if (b.status === 'REMOVED' || b.status === 'DELETED' || b.status === 'DISPOSED') continue;
    if ((b.stock || 0) <= 0) continue;
    if (b.location?.zone === 'RESERVE') {
      const k = `${b.location.rack || 'RES1'}:${Number(b.location.shelf || 1)}:${Number(b.location.bin || 1)}`;
      reserveCountMap.set(k, (reserveCountMap.get(k) || 0) + 1);
    }
  }

  // Tìm các ô chính A..F chưa được quy hoạch trong medicinelocations (nếu còn trống)
  const freeMainSlots = [];
  for (const z of VALID_MAIN_ZONES) {
    for (let r = 1; r <= 4; r++) {
      const rack = `${z}${r}`;
      for (let s = 1; s <= 4; s++) {
        for (let b = 1; b <= 10; b++) {
          const coord = `${z}:${rack}:${s}:${b}`;
          if (!locByCoord.has(coord)) {
            freeMainSlots.push({ zone: z, rack, shelf: s, bin: b, slotType: 'MAIN' });
          }
        }
      }
    }
  }

  // 1. Kiểm tra các lô MAIN đặt sai ô hoặc trùng nhiều loại thuốc trong cùng 1 ô MAIN
  const batchRelocations = [];
  const plannedTargetForUnassigned = new Map(); // medicineId -> target location
  const batchProjectedLoc = new Map(); // batchId -> simulated location sau bước 1

  for (const b of centralBatches) {
    const bId = String(b._id);
    if (!b.location) continue;
    batchProjectedLoc.set(bId, { ...b.location });

    if (b.status === 'REMOVED' || b.status === 'DELETED' || b.status === 'DISPOSED') continue;
    if ((b.stock || 0) <= 0) continue;

    const loc = b.location;
    if (loc.zone === 'RESERVE' || loc.slotType === 'RESERVE') continue;

    const coord = `${loc.zone}:${loc.rack}:${Number(loc.shelf || 1)}:${Number(loc.bin || 1)}`;
    const coordOwner = locByCoord.get(coord);
    const medId = String(b.medicineId);

    // Nếu ô MAIN đang thuộc về 1 thuốc khác trong medicinelocations -> lô này đang đè nhầm ô
    if (coordOwner && String(coordOwner.medicineId) !== medId) {
      let targetLoc = plannedTargetForUnassigned.get(medId);

      if (!targetLoc) {
        const ownPlanned = locByMedId.get(medId);
        if (ownPlanned) {
          targetLoc = {
            zone: ownPlanned.zone,
            rack: ownPlanned.rack,
            shelf: Number(ownPlanned.shelf),
            bin: Number(ownPlanned.bin),
            slotType: 'MAIN',
          };
        } else if (freeMainSlots.length > 0) {
          targetLoc = freeMainSlots.shift();
        } else {
          targetLoc = pickLeastLoadedReserveSlot(reserveCountMap);
          const rk = `${targetLoc.rack}:${targetLoc.shelf}:${targetLoc.bin}`;
          reserveCountMap.set(rk, (reserveCountMap.get(rk) || 0) + 1);
        }
        plannedTargetForUnassigned.set(medId, targetLoc);
      }

      batchRelocations.push({
        batchId: b._id,
        batchNo: b.batchNo,
        medicineId: medId,
        medicineName: medMap.get(medId)?.name || medId,
        stock: b.stock,
        from: { ...loc },
        to: targetLoc,
      });
      batchProjectedLoc.set(bId, targetLoc);
    }
  }

  // 2. Kiểm tra các lô ở zone='RESERVE' nhưng slotType != 'RESERVE'
  const reserveSlotTypeFixes = [];
  for (const b of centralBatches) {
    if (b.location?.zone === 'RESERVE' && b.location?.slotType !== 'RESERVE') {
      reserveSlotTypeFixes.push({
        batchId: b._id,
        batchNo: b.batchNo,
        medicineId: String(b.medicineId),
        medicineName: medMap.get(String(b.medicineId))?.name || String(b.medicineId),
        stock: b.stock,
        location: { ...b.location },
      });
      batchProjectedLoc.set(String(b._id), { ...b.location, slotType: 'RESERVE' });
    }
  }

  // 3. Cách 2 (nếu bật --replenish): Kéo hàng từ RESERVE lên lấp đầy các ô MAIN đang trống
  const computeMainStockByCoord = () => {
    const map = new Map();
    for (const b of centralBatches) {
      if (b.status === 'REMOVED' || b.status === 'DELETED' || b.status === 'DISPOSED') continue;
      if ((b.stock || 0) <= 0) continue;
      const effLoc = batchProjectedLoc.get(String(b._id)) || b.location;
      if (!effLoc || effLoc.zone === 'RESERVE' || effLoc.slotType === 'RESERVE') continue;
      const coord = `${effLoc.zone}:${effLoc.rack}:${Number(effLoc.shelf || 1)}:${Number(effLoc.bin || 1)}`;
      map.set(coord, (map.get(coord) || 0) + Number(b.stock || 0));
    }
    return map;
  };

  let mainStockByCoord = computeMainStockByCoord();
  const sameMedReplenishments = [];
  const releasedEmptyLocations = [];
  const newMainLocationDocs = [];
  const reserveToNewMainMoves = [];

  if (replenish) {
    const now = new Date();
    // Gom các lô ACTIVE còn hàng & chưa bị giữ chỗ đang nằm ở RESERVE, sắp theo FEFO (cận hạn trước nhưng chưa hết hạn)
    const eligibleReserveByMed = new Map();
    for (const b of centralBatches) {
      if (b.status !== 'ACTIVE' || (b.stock || 0) <= 0 || (b.reservedQty || 0) > 0) continue;
      const effLoc = batchProjectedLoc.get(String(b._id)) || b.location;
      if (!effLoc || (effLoc.zone !== 'RESERVE' && effLoc.slotType !== 'RESERVE')) continue;
      if (b.expDate && new Date(b.expDate) < now) continue; // Không đẩy lô quá hạn lên Kệ chính
      const mid = String(b.medicineId);
      if (!eligibleReserveByMed.has(mid)) eligibleReserveByMed.set(mid, []);
      eligibleReserveByMed.get(mid).push(b);
    }

    for (const list of eligibleReserveByMed.values()) {
      list.sort((a, b) => new Date(a.expDate || '2099-12-31') - new Date(b.expDate || '2099-12-31'));
    }

    const usedBatchIds = new Set();

    // 3a. Ưu tiên kéo hàng cùng thuốc từ RESERVE lên ô MAIN đang trống của chính thuốc đó (vd: Salonpas A-A2-T3-B9)
    for (const loc of mainLocations) {
      const coord = `${loc.zone}:${loc.rack}:${Number(loc.shelf)}:${Number(loc.bin)}`;
      if ((mainStockByCoord.get(coord) || 0) > 0) continue;

      const mid = String(loc.medicineId);
      const candidates = (eligibleReserveByMed.get(mid) || []).filter((b) => !usedBatchIds.has(String(b._id)));
      if (candidates.length === 0) continue;

      let pickedQty = 0;
      const maxCap = Number(loc.maxCapacity || 200);
      for (const batch of candidates) {
        if (pickedQty >= 40 && pickedQty + Number(batch.stock || 0) > maxCap) break;
        const targetCoord = {
          zone: loc.zone,
          rack: loc.rack,
          shelf: Number(loc.shelf),
          bin: Number(loc.bin),
          slotType: 'MAIN',
        };
        sameMedReplenishments.push({
          batchId: batch._id,
          batchNo: batch.batchNo,
          medicineId: mid,
          medicineName: medMap.get(mid)?.name || loc.medicineName || mid,
          stock: batch.stock,
          from: { ...(batchProjectedLoc.get(String(batch._id)) || batch.location) },
          to: targetCoord,
        });
        usedBatchIds.add(String(batch._id));
        batchProjectedLoc.set(String(batch._id), targetCoord);
        pickedQty += Number(batch.stock || 0);
        if (pickedQty >= 40) break;
      }
    }

    mainStockByCoord = computeMainStockByCoord();

    // 3b. Giải phóng các ô MAIN vẫn đang trống (thuốc đã hết cả ở MAIN lẫn RESERVE)
    const vacantSlots = [...freeMainSlots];
    const remainingMainLocs = [];
    for (const loc of mainLocations) {
      const coord = `${loc.zone}:${loc.rack}:${Number(loc.shelf)}:${Number(loc.bin)}`;
      if ((mainStockByCoord.get(coord) || 0) === 0) {
        releasedEmptyLocations.push({
          locationId: loc._id,
          coord,
          zone: loc.zone,
          rack: loc.rack,
          shelf: Number(loc.shelf),
          bin: Number(loc.bin),
          medicineId: String(loc.medicineId),
          medicineName: loc.medicineName,
        });
        vacantSlots.push({
          zone: loc.zone,
          rack: loc.rack,
          shelf: Number(loc.shelf),
          bin: Number(loc.bin),
          slotType: 'MAIN',
        });
        locByMedId.delete(String(loc.medicineId));
        locByCoord.delete(coord);
      } else {
        remainingMainLocs.push(loc);
      }
    }

    vacantSlots.sort((a, b) =>
      a.zone !== b.zone ? a.zone.localeCompare(b.zone)
        : a.rack !== b.rack ? a.rack.localeCompare(b.rack)
        : a.shelf !== b.shelf ? a.shelf - b.shelf
        : a.bin - b.bin,
    );

    // 3c. Chọn thuốc đang có hàng ACTIVE ở RESERVE (ưu tiên khớp nhóm GSP & tồn nhiều) để lấp đầy vacantSlots
    const reserveCandidates = [];
    for (const [mid, batches] of eligibleReserveByMed.entries()) {
      if (locByMedId.has(mid)) continue; // Thuốc đã có ô MAIN khác
      const availBatches = batches.filter((b) => !usedBatchIds.has(String(b._id)));
      if (availBatches.length === 0) continue;
      const med = medMap.get(mid);
      const totalReserveActive = availBatches.reduce((s, b) => s + Number(b.stock || 0), 0);
      reserveCandidates.push({
        medicineId: mid,
        medicineName: med?.name || mid,
        unit: med?.unit || 'Hộp',
        category: med?.category || '',
        preferredZone: resolveCategoryZone(med?.category),
        totalReserveActive,
        batches: availBatches,
      });
    }

    // Ưu tiên thuốc có tổng tồn RESERVE cao hơn trước khi khớp từng khu
    reserveCandidates.sort((a, b) => b.totalReserveActive - a.totalReserveActive);
    const assignedNewMeds = new Set();

    // Lượt 1: Khớp đúng Zone GSP (preferredZone === slot.zone); Lượt 2: Dùng ứng viên còn lại nếu khu đó hết ứng viên cùng nhóm
    const unassignedSlots = [];
    const assignCandidateToSlot = (slot, candidate, zoneMatched) => {
      assignedNewMeds.add(candidate.medicineId);
      const newLocDoc = {
        medicineId: candidate.medicineId,
        medicineName: candidate.medicineName,
        unit: candidate.unit,
        zone: slot.zone,
        rack: slot.rack,
        shelf: slot.shelf,
        bin: slot.bin,
        maxCapacity: 200,
        binStatus: 'OCCUPIED',
        createdAt: now,
        updatedAt: now,
      };
      newMainLocationDocs.push(newLocDoc);

      let pickedQty = 0;
      for (const batch of candidate.batches) {
        if (pickedQty >= 40 && pickedQty + Number(batch.stock || 0) > 200) break;
        const targetCoord = {
          zone: slot.zone,
          rack: slot.rack,
          shelf: slot.shelf,
          bin: slot.bin,
          slotType: 'MAIN',
        };
        reserveToNewMainMoves.push({
          batchId: batch._id,
          batchNo: batch.batchNo,
          medicineId: candidate.medicineId,
          medicineName: candidate.medicineName,
          preferredZone: candidate.preferredZone,
          assignedZone: slot.zone,
          zoneMatched,
          stock: batch.stock,
          from: { ...(batchProjectedLoc.get(String(batch._id)) || batch.location) },
          to: targetCoord,
        });
        usedBatchIds.add(String(batch._id));
        batchProjectedLoc.set(String(batch._id), targetCoord);
        pickedQty += Number(batch.stock || 0);
        if (pickedQty >= 40) break;
      }
    };

    for (const slot of vacantSlots) {
      const exactMatch = reserveCandidates.find(
        (c) => !assignedNewMeds.has(c.medicineId) && c.preferredZone === slot.zone,
      );
      if (exactMatch) {
        assignCandidateToSlot(slot, exactMatch, true);
      } else {
        unassignedSlots.push(slot);
      }
    }

    for (const slot of unassignedSlots) {
      const fallbackMatch = reserveCandidates.find((c) => !assignedNewMeds.has(c.medicineId));
      if (!fallbackMatch) break;
      assignCandidateToSlot(slot, fallbackMatch, false);
    }

    mainStockByCoord = computeMainStockByCoord();
  }

  // 4. Kiểm tra binStatus trên medicinelocations (khu A..F còn lại) và field legacy currentStock
  const releasedLocIdSet = new Set(releasedEmptyLocations.map((r) => String(r.locationId)));
  const binStatusFixes = [];
  let legacyCurrentStockCount = 0;
  for (const loc of locations) {
    if (loc.zone === 'RESERVE' || releasedLocIdSet.has(String(loc._id))) continue;
    if (loc.currentStock !== undefined) {
      legacyCurrentStockCount++;
    }
    const coord = `${loc.zone}:${loc.rack}:${Number(loc.shelf)}:${Number(loc.bin)}`;
    const actualStock = mainStockByCoord.get(coord) || 0;
    const expectedStatus = actualStock > 0 ? 'OCCUPIED' : 'EMPTY';
    if (loc.binStatus !== expectedStatus) {
      binStatusFixes.push({
        locationId: loc._id,
        coord,
        medicineId: String(loc.medicineId),
        medicineName: loc.medicineName,
        oldStatus: loc.binStatus || '(null)',
        newStatus: expectedStatus,
        actualStock,
      });
    }
  }

  // 4. Kiểm tra medicines.stock so với tổng batch ACTIVE tại CENTRAL_WH
  const centralActiveSumByMed = new Map();
  for (const b of centralBatches) {
    if (b.status === 'ACTIVE' && (b.stock || 0) > 0) {
      const mid = String(b.medicineId);
      centralActiveSumByMed.set(mid, (centralActiveSumByMed.get(mid) || 0) + Number(b.stock || 0));
    }
  }

  const medicineStockFixes = [];
  if (!skipStockSync) {
    for (const med of medicines) {
      const mid = String(med._id);
      const expectedStock = centralActiveSumByMed.get(mid) || 0;
      const expectedStatus = expectedStock > 0 ? 'In Stock' : 'Out of Stock';
      if ((med.stock || 0) !== expectedStock) {
        medicineStockFixes.push({
          medicineId: med._id,
          name: med.name,
          oldStock: med.stock || 0,
          stockMissing: med.stock === undefined || med.stock === null,
          newStock: expectedStock,
          newStatus: expectedStatus,
        });
      }
    }
  }

  let appliedMedicineStockFixesCount = 0;
  let skippedConcurrentStockUpdatesCount = 0;

  // Thực thi ghi DB nếu --apply được bật
  if (!dryRun) {
    // 1. Gỡ các bản ghi RESERVE sai chuẩn và giải phóng các ô MAIN trống trước khi chèn quy hoạch mới (tránh đụng unique index)
    const idsToDelete = [
      ...reserveLocationDocs.map((d) => d._id),
      ...releasedEmptyLocations.map((r) => r.locationId),
    ];
    if (idsToDelete.length > 0) {
      await locationsCol.deleteMany({ _id: { $in: idsToDelete } });
    }

    // 2. Chèn quy hoạch MAIN mới cho các thuốc được châm từ Khu Dự Trữ
    if (newMainLocationDocs.length > 0) {
      await locationsCol.insertMany(newMainLocationDocs);
    }

    // 3. Chuẩn hóa slotType cho các lô nằm hẳn tại RESERVE trước (không ghi đè lô sắp di chuyển ở bước 4)
    const allBatchMoves = [...batchRelocations, ...sameMedReplenishments, ...reserveToNewMainMoves];
    const movedBatchIds = new Set(allBatchMoves.map((m) => String(m.batchId)));
    for (const fix of reserveSlotTypeFixes) {
      if (movedBatchIds.has(String(fix.batchId))) continue;
      await batchesCol.updateOne(
        { _id: fix.batchId },
        { $set: { 'location.slotType': 'RESERVE' } },
      );
    }

    // 4. Di chuyển các lô (tách lô đè nhầm + châm hàng từ RESERVE lên MAIN) bằng một vòng lặp thống nhất
    for (const move of allBatchMoves) {
      await batchesCol.updateOne(
        { _id: move.batchId },
        {
          $set: {
            'location.zone': move.to.zone,
            'location.rack': move.to.rack,
            'location.shelf': move.to.shelf,
            'location.bin': move.to.bin,
            'location.slotType': move.to.slotType,
          },
        },
      );
    }

    for (const bs of binStatusFixes) {
      await locationsCol.updateOne(
        { _id: bs.locationId },
        { $set: { binStatus: bs.newStatus } },
      );
    }

    if (legacyCurrentStockCount > 0) {
      await locationsCol.updateMany(
        { currentStock: { $exists: true } },
        { $unset: { currentStock: '' } },
      );
    }

    if (!skipStockSync) {
      for (const ms of medicineStockFixes) {
        // Cập nhật lạc quan (Compare-And-Set): chỉ ghi nếu tồn kho hiện tại vẫn khớp snapshot ban đầu để tránh ghi đè traffic thật
        const casFilter = ms.stockMissing
          ? { _id: ms.medicineId, $or: [{ stock: 0 }, { stock: null }, { stock: { $exists: false } }] }
          : { _id: ms.medicineId, stock: ms.oldStock };
        const updateRes = await medicinesCol.updateOne(
          casFilter,
          { $set: { stock: ms.newStock, status: ms.newStatus } },
        );
        const modifiedCount =
          updateRes && typeof updateRes.modifiedCount === 'number' ? updateRes.modifiedCount : 1;
        if (modifiedCount > 0) {
          appliedMedicineStockFixesCount++;
        } else {
          skippedConcurrentStockUpdatesCount++;
        }
      }
    }
  }

  return {
    mode: dryRun ? 'DRY_RUN' : 'APPLIED',
    replenishEnabled: replenish,
    skipStockSync,
    summary: {
      batchRelocationsCount: batchRelocations.length,
      reserveSlotTypeFixesCount: reserveSlotTypeFixes.length,
      reserveLocationsRemovedCount: reserveLocationDocs.length,
      sameMedReplenishmentsCount: sameMedReplenishments.length,
      releasedEmptyLocationsCount: releasedEmptyLocations.length,
      newMainLocationsCreatedCount: newMainLocationDocs.length,
      reserveToNewMainBatchesCount: reserveToNewMainMoves.length,
      zoneMatchedNewBinsCount: reserveToNewMainMoves.filter((m) => m.zoneMatched).length,
      zoneFallbackNewBinsCount: reserveToNewMainMoves.filter((m) => !m.zoneMatched).length,
      binStatusFixesCount: binStatusFixes.length,
      legacyCurrentStockRemovedCount: legacyCurrentStockCount,
      medicineStockFixesCount: medicineStockFixes.length,
      appliedMedicineStockFixesCount,
      skippedConcurrentStockUpdatesCount,
    },
    details: {
      batchRelocations,
      reserveSlotTypeFixes,
      reserveLocationsToRemove: reserveLocationDocs.map((d) => ({
        _id: d._id,
        coord: `${d.zone}:${d.rack}:${d.shelf}:${d.bin}`,
        medicineId: d.medicineId,
        medicineName: d.medicineName,
      })),
      sameMedReplenishments,
      releasedEmptyLocationsSample: releasedEmptyLocations.slice(0, 15),
      reserveToNewMainMovesSample: reserveToNewMainMoves.slice(0, 20),
      binStatusFixes,
      medicineStockFixesSample: medicineStockFixes.slice(0, 15),
    },
  };
}

// Chạy CLI trực tiếp
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2);
    const apply = args.includes('--apply');
    const replenish = args.includes('--replenish');
    const skipStockSync = args.includes('--skip-stock-sync');
    const rawUri = process.env.MONGODB_INVENTORY_URI || process.env.MONGODB_URI;

    if (!rawUri) {
      console.error('❌ Thiếu MONGODB_INVENTORY_URI hoặc MONGODB_URI trong .env');
      process.exit(1);
    }

    // Tự động chuyển host.docker.internal -> 127.0.0.1 khi chạy script từ máy host
    const uri = rawUri.trim().replace(/^["']|["']$/g, '').replace('host.docker.internal', '127.0.0.1');
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });

    try {
      await client.connect();
      const db = client.db();
      console.log(
        `🔌 Đã kết nối DB: ${db.databaseName} (Chế độ: ${apply ? 'APPLY - GHI THẬT' : 'DRY-RUN - CHỈ ĐỌC'}${replenish ? ' + CÁCH 2 REPLENISH' : ''})`,
      );

      // Sao lưu snapshot JSON trước khi thực thi --apply
      if (apply) {
        const backupDir = path.resolve(__dirname, '../../.temp/warehouse-backups');
        fs.mkdirSync(backupDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(backupDir, `reconcile-backup-${stamp}.json`);
        const [locs, centralBatches, meds] = await Promise.all([
          db.collection('medicinelocations').find({}).toArray(),
          db.collection('medicinebatches').find({ branchId: 'CENTRAL_WH' }).toArray(),
          db.collection('medicines').find({}).project({ _id: 1, name: 1, stock: 1, status: 1 }).toArray(),
        ]);
        fs.writeFileSync(
          backupFile,
          JSON.stringify({ createdAt: new Date().toISOString(), medicinelocations: locs, centralBatches, medicines: meds }, null, 2),
          'utf8',
        );
        console.log(`💾 Đã sao lưu dữ liệu gốc tại: ${backupFile}`);
      }

      const report = await reconcileWarehouseLocations(db, { apply, replenish, skipStockSync });
      console.log(`\n📊 BÁO CÁO ĐỐI SOÁT & CHUẨN HÓA SƠ ĐỒ KHO (${replenish ? 'CÁCH 2: PHƯƠNG ÁN A + CHÂM HÀNG KỆ CHÍNH' : 'PHƯƠNG ÁN A'}):`);
      console.log(JSON.stringify(report, null, 2));
    } finally {
      await client.close();
    }
  })().catch((err) => {
    console.error('❌ Lỗi khi chạy đối soát sơ đồ kho:', err.message || err);
    process.exit(1);
  });
}

module.exports = { reconcileWarehouseLocations };
