import { RpcException } from '@nestjs/microservices';
import { ClientSession, Model } from 'mongoose';
import { MedicineBatch } from './schemas/medicine-batch.schema';
import { MedicineLocation } from './schemas/medicine-location.schema';

// Danh sách các phân khu kệ chính chuẩn GSP và khu dự trữ
export const MAIN_WAREHOUSE_ZONES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export const RESERVE_RACKS = ['RES1', 'RES2', 'RES3', 'RES4'] as const;
export const DEFAULT_BIN_CAPACITY = 200;
export const LOW_STOCK_RATIO = 0.2; // Dưới 20% sức chứa (tương đương < 40 với thùng 200) -> Sắp hết hàng

export interface WarehouseCoord {
  zone: string;
  rack: string;
  shelf: number;
  bin: number;
  slotType?: 'MAIN' | 'RESERVE' | string;
}

/**
 * Ánh xạ tên danh mục thuốc (131+ category) về phân khu GSP chuẩn A..F.
 */
export function resolveCategoryZone(category?: string): string {
  const c = (category || '').toLowerCase().trim();
  if (!c) return 'A';

  if (
    c.includes('kháng sinh') ||
    c.includes('kháng nấm') ||
    c.includes('kháng virus') ||
    c.includes('kháng lao') ||
    c.includes('giun sán') ||
    c.includes('sốt rét')
  ) {
    return 'A';
  }
  if (
    c.includes('hạ sốt') ||
    c.includes('giảm đau') ||
    c.includes('kháng viêm') ||
    c.includes('ho') ||
    c.includes('hen suyễn') ||
    c.includes('sổ mũi') ||
    c.includes('xịt mũi') ||
    c.includes('viêm xoang') ||
    c.includes('tai mũi họng') ||
    c.includes('hô hấp') ||
    c.includes('dầu nóng') ||
    c.includes('miếng dán')
  ) {
    return 'B';
  }
  if (
    c.includes('tim mạch') ||
    c.includes('huyết áp') ||
    c.includes('tiểu đường') ||
    c.includes('mỡ máu') ||
    c.includes('chống đông') ||
    c.includes('lợi tiểu') ||
    c.includes('trĩ') ||
    c.includes('thiếu máu') ||
    c.includes('cầm máu')
  ) {
    return 'C';
  }
  if (
    c.includes('tiêu hóa') ||
    c.includes('tiêu hoá') ||
    c.includes('dạ dày') ||
    c.includes('gan') ||
    c.includes('tiêu chảy') ||
    c.includes('táo bón') ||
    c.includes('probiotic') ||
    c.includes('nhuận tràng') ||
    c.includes('chống nôn')
  ) {
    return 'D';
  }
  if (
    c.includes('vitamin') ||
    c.includes('chức năng') ||
    c.includes('bổ') ||
    c.includes('dinh dưỡng') ||
    c.includes('da') ||
    c.includes('dị ứng') ||
    c.includes('mụn') ||
    c.includes('sát khuẩn') ||
    c.includes('mỹ phẩm') ||
    c.includes('đề kháng')
  ) {
    return 'E';
  }
  return 'F';
}

/**
 * Helper chạy query Mongoose an toàn có áp trần .limit() và hỗ trợ mock query trong unit test
 */
async function execBoundedLeanFind(
  query: any,
  fields: string,
  maxRows: number,
  session?: ClientSession | null,
): Promise<any[]> {
  if (session && typeof query?.session === 'function') query.session(session);
  if (typeof query?.select === 'function') query.select(fields);
  if (typeof query?.limit === 'function') query.limit(maxRows);
  return typeof query?.lean === 'function' ? query.lean().exec() : query.exec();
}

/**
 * Đồng bộ trạng thái vật lý (OCCUPIED / EMPTY) trong MedicineLocation
 * dựa trên tổng tồn kho thực tế của các lô MAIN còn hàng tại Kho Tổng (CENTRAL_WH).
 */
export async function syncBinLocationsStatus(
  batchModel: Model<MedicineBatch>,
  locationModel: Model<MedicineLocation>,
  locations: Array<Partial<WarehouseCoord>>,
  session?: ClientSession | null,
): Promise<void> {
  const seen = new Set<string>();

  for (const loc of locations) {
    if (!loc?.zone || !loc?.rack) continue;
    if (loc.zone === 'RESERVE' || loc.slotType === 'RESERVE') continue;

    const shelf = Number(loc.shelf || 1);
    const bin = Number(loc.bin || 1);
    const key = `${loc.zone}:${loc.rack}:${shelf}:${bin}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const remainingBatches = await execBoundedLeanFind(
      batchModel.find({
        branchId: 'CENTRAL_WH',
        'location.zone': loc.zone,
        'location.rack': loc.rack,
        'location.shelf': shelf,
        'location.bin': bin,
        'location.slotType': { $ne: 'RESERVE' },
        status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
        stock: { $gt: 0 },
      }),
      'stock',
      500,
      session,
    );
    const totalStock = remainingBatches.reduce((sum, b: any) => sum + Math.max(0, Number(b.stock || 0)), 0);
    const nextStatus = totalStock > 0 ? 'OCCUPIED' : 'EMPTY';

    const updateOp = locationModel.updateOne(
      {
        zone: loc.zone,
        rack: loc.rack,
        shelf,
        bin,
      },
      { $set: { binStatus: nextStatus } },
    );
    if (session) updateOp.session(session);
    await updateOp.exec();
  }
}

/**
 * Tìm ô ít lô nhất trong Khu Dự Trữ (RES1..RES4) để rải đều hàng dự trữ,
 * tránh dồn hết toàn bộ lô thừa vào RES1-T1-B1.
 */
export async function pickLeastLoadedReserveSlot(
  batchModel: Model<MedicineBatch>,
  session?: ClientSession | null,
  excludeKeys: Set<string> = new Set(),
): Promise<WarehouseCoord> {
  const existing = await execBoundedLeanFind(
    batchModel.find({
      branchId: 'CENTRAL_WH',
      'location.zone': 'RESERVE',
      stock: { $gt: 0 },
      status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
    }),
    'location',
    5000,
    session,
  );

  const countMap = new Map<string, number>();
  for (const b of existing as any[]) {
    const r = b.location?.rack || 'RES1';
    const s = Number(b.location?.shelf || 1);
    const bin = Number(b.location?.bin || 1);
    const k = `${r}:${s}:${bin}`;
    countMap.set(k, (countMap.get(k) || 0) + 1);
  }

  let best: WarehouseCoord = { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' };
  let minCount = Infinity;

  // Ưu tiên RES4 -> RES3 -> RES2 -> RES1 để giảm tải cho RES1
  for (const rack of [...RESERVE_RACKS].reverse()) {
    for (let shelf = 1; shelf <= 4; shelf++) {
      for (let bin = 1; bin <= 10; bin++) {
        const key = `${rack}:${shelf}:${bin}`;
        const penalty = excludeKeys.has(key) ? 0.5 : 0;
        const count = (countMap.get(key) || 0) + penalty;
        if (count < minCount) {
          minCount = count;
          best = { zone: 'RESERVE', rack, shelf, bin, slotType: 'RESERVE' };
          if (count === 0) return best;
        }
      }
    }
  }
  return best;
}

/**
 * Tìm một ô trống chưa bị chiếm trên kệ chính (ưu tiên đúng Zone của category).
 * Nếu cả 960 ô chính A..F đều đã có chủ, trả về một ô ít tải trong Khu Dự Trữ RESERVE
 * để tuyệt đối không bao giờ đè nhầm thuốc mới lên ô A-A1-T1-B1 của thuốc khác.
 */
export async function findAvailableBinOrReserve(
  batchModel: Model<MedicineBatch>,
  locationModel: Model<MedicineLocation>,
  category?: string,
  session?: ClientSession | null,
): Promise<WarehouseCoord> {
  const preferredZone = resolveCategoryZone(category);
  const zoneOrder = [preferredZone, ...MAIN_WAREHOUSE_ZONES.filter((z) => z !== preferredZone)];

  const plannedLocs = await execBoundedLeanFind(
    locationModel.find({ zone: { $in: [...MAIN_WAREHOUSE_ZONES] } }),
    'zone rack shelf bin',
    2000,
    session,
  );

  const occupiedBatches = await execBoundedLeanFind(
    batchModel.find({
      branchId: 'CENTRAL_WH',
      'location.zone': { $in: [...MAIN_WAREHOUSE_ZONES] },
      'location.slotType': { $ne: 'RESERVE' },
      stock: { $gt: 0 },
      status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
    }),
    'location',
    5000,
    session,
  );

  const takenCoords = new Set<string>();
  for (const l of plannedLocs as any[]) {
    takenCoords.add(`${l.zone}:${l.rack}:${Number(l.shelf)}:${Number(l.bin)}`);
  }
  for (const b of occupiedBatches as any[]) {
    if (b.location?.zone && b.location?.rack) {
      takenCoords.add(`${b.location.zone}:${b.location.rack}:${Number(b.location.shelf || 1)}:${Number(b.location.bin || 1)}`);
    }
  }

  for (const z of zoneOrder) {
    for (let r = 1; r <= 4; r++) {
      const rack = `${z}${r}`;
      for (let s = 1; s <= 4; s++) {
        for (let bin = 1; bin <= 10; bin++) {
          const coord = `${z}:${rack}:${s}:${bin}`;
          if (!takenCoords.has(coord)) {
            return { zone: z, rack, shelf: s, bin, slotType: 'MAIN' };
          }
        }
      }
    }
  }

  // Kệ chính đã kín 960/960 ô -> xếp tạm vào Khu Dự Trữ (RESERVE)
  return pickLeastLoadedReserveSlot(batchModel, session);
}

/**
 * Kiểm tra ràng buộc "1 Thuốc = Tối đa 1 Ô Kệ Chính (MAIN)":
 * Nếu thuốc đã được quy hoạch tại một ô MAIN khác và ô đó vẫn còn tồn kho thực tế > 0
 * (ngoài các lô đang được di dời cùng đợt trong excludeBatchIds), chặn ngay (HTTP 409) để tránh mồ côi lô cũ.
 */
export async function ensureNoActiveStockAtOtherMainBin(
  batchModel: Model<MedicineBatch>,
  locationModel: Model<MedicineLocation> | undefined,
  medicineId: string,
  targetCoord: WarehouseCoord,
  session?: ClientSession | null,
  excludeBatchIds: any[] = [],
): Promise<any> {
  if (!locationModel || !medicineId) return null;

  const locQ: any = locationModel.findOne({ medicineId });
  if (session && typeof locQ?.session === 'function') locQ.session(session);
  const existingLoc = typeof locQ?.lean === 'function' ? await locQ.lean().exec() : await locQ.exec();
  if (!existingLoc) return null;

  const isSameBin =
    existingLoc.zone === targetCoord.zone &&
    existingLoc.rack === targetCoord.rack &&
    Number(existingLoc.shelf) === Number(targetCoord.shelf) &&
    Number(existingLoc.bin) === Number(targetCoord.bin);

  if (isSameBin) return existingLoc;

  const countFilter: any = {
    branchId: 'CENTRAL_WH',
    medicineId,
    'location.zone': existingLoc.zone,
    'location.rack': existingLoc.rack,
    'location.shelf': Number(existingLoc.shelf),
    'location.bin': Number(existingLoc.bin),
    'location.slotType': { $ne: 'RESERVE' },
    stock: { $gt: 0 },
    status: { $nin: ['REMOVED', 'DELETED', 'DISPOSED'] },
  };
  if (excludeBatchIds.length > 0) {
    countFilter._id = { $nin: excludeBatchIds };
  }

  let activeAtOldMain = 0;
  if (typeof (batchModel as any).countDocuments === 'function') {
    const cq: any = batchModel.countDocuments(countFilter);
    if (session && typeof cq?.session === 'function') cq.session(session);
    activeAtOldMain = await cq.exec();
  } else {
    const found = await execBoundedLeanFind(batchModel.find(countFilter), '_id', 10, session);
    activeAtOldMain = found.length;
  }

  if (activeAtOldMain > 0) {
    throw new RpcException({
      statusCode: 409,
      message: `Thuốc này đang còn tồn kho tại ô Kệ chính ${existingLoc.zone}-${existingLoc.rack}-T${existingLoc.shelf}-B${existingLoc.bin}. Theo chuẩn GSP, phải dời hết tồn ở ô cũ trước khi gán ô Kệ chính mới!`,
    });
  }

  return existingLoc;
}

/**
 * Chiếm/cập nhật khóa duy nhất trên MedicineLocation TRƯỚC khi ghi batchModel
 * để ngăn race condition trộn 2 SKU trên MongoDB standalone (fallback không transaction).
 */
export async function claimMainLocationSlot(
  batchModel: Model<MedicineBatch>,
  locationModel: Model<MedicineLocation> | undefined,
  params: {
    medicineId: string;
    medicineName: string;
    unit: string;
    location: WarehouseCoord;
    binStatus?: 'OCCUPIED' | 'EMPTY';
    maxCapacity?: number;
    excludeBatchIds?: any[];
  },
  session?: ClientSession | null,
): Promise<any> {
  if (!locationModel) return null;

  await ensureNoActiveStockAtOtherMainBin(
    batchModel,
    locationModel,
    params.medicineId,
    params.location,
    session,
    params.excludeBatchIds || [],
  );

  try {
    const upsertOp: any = locationModel.findOneAndUpdate(
      { medicineId: params.medicineId },
      {
        $set: {
          medicineId: params.medicineId,
          medicineName: params.medicineName || 'Dược phẩm',
          unit: params.unit || 'Hộp',
          zone: params.location.zone,
          rack: params.location.rack,
          shelf: Number(params.location.shelf),
          bin: Number(params.location.bin),
          binStatus: params.binStatus || 'OCCUPIED',
          ...(params.maxCapacity ? { maxCapacity: params.maxCapacity } : {}),
        },
      },
      { upsert: true, new: true },
    );
    if (session && typeof upsertOp?.session === 'function') upsertOp.session(session);
    return await upsertOp.exec();
  } catch (err: any) {
    if (err?.code === 11000) {
      throw new RpcException({
        statusCode: 409,
        message: 'Ô Kệ chính đích vừa được người khác gán cho thuốc khác (xung đột đồng thời). Vui lòng chọn ô trống khác!',
      });
    }
    throw err;
  }
}
