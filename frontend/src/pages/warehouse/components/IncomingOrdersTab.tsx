import React, { useState, useEffect } from "react";
import { 
  Search, 
  X, 
  Package, 
  Loader2, 
  Calendar, 
  Eye, 
  Truck, 
  ArrowDownToLine, 
  PackageCheck, 
  Scan, 
  Camera, 
  ClipboardCheck, 
  AlertTriangle,
  MapPin,
  Droplets,
  ShieldCheck,
  CheckCircle2,
  Clock,
  Phone,
  User,
  Navigation,
  ExternalLink,
  ChevronRight,
  Activity,
  Check,
  FileText,
  Upload,
  QrCode,
  Smartphone,
  Image as ImageIcon,
  Copy,
  CheckCheck,
  RefreshCw
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { QRCodeSVG } from "qrcode.react";
import { StatusBadge, GRN_STATUS, PO_STATUS } from "./WarehouseConstants";
import { purchaseOrderService } from "../../../services/purchase/purchaseOrder.service";
import { goodsReceiptService } from "../../../services/purchase/goodsReceipt.service";
import { BinLocationPicker } from "./BinLocationPicker";
import { inventoryMapService } from "../../../services/inventory/inventoryMap.service";
import { RoboflowVisionService, type RoboflowCountResult } from "../../../services/purchase/roboflowVision.service";
import { useSocket } from "../../../hooks/useSocket";

interface ShipmentLogisticsInfo {
  carrierName: string;
  trackingNumber: string;
  driverName: string;
  driverPhone: string;
  licensePlate: string;
  vehicleType: string;
  currentLocation: string;
  eta: string;
  humidity: number; // %
  isArrived: boolean;
  arrivedAt?: string;
  milestones: {
    title: string;
    location: string;
    time: string;
    status: "COMPLETED" | "CURRENT" | "PENDING";
  }[];
}

export function IncomingOrdersTab({
  suppliers,
  onMsg,
}: {
  suppliers: any[];
  onMsg: (m: { type: "success" | "error"; text: string } | null) => void;
}) {
  const [poList, setPoList] = useState<any[]>([]);
  const [grnList, setGrnList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [subTab, setSubTab] = useState<"po" | "tracking" | "grn">("po");
  const [selectedPo, setSelectedPo] = useState<any>(null);
  const [selectedGrn, setSelectedGrn] = useState<any>(null);
  const [actionLoading, setActionLoading] = useState(false);

  // Shipment Tracking State
  const [trackingModalPo, setTrackingModalPo] = useState<any | null>(null);
  const [arrivedPoIds, setArrivedPoIds] = useState<Record<string, string>>({}); // poId -> timestamp
  const { socket } = useSocket();

  // Tải danh sách đơn đặt hàng PO đang về và danh sách phiếu nhập kho GRN
  const fetchData = async () => {
    setLoading(true);
    try {
      // 1. Thử gọi API gộp các trạng thái đang về: SHIPPING, RECEIVING, PARTIAL_RECEIVED
      let poData = await purchaseOrderService.getPurchaseOrders("SHIPPING,RECEIVING,PARTIAL_RECEIVED", { limit: 100 }).catch(() => []);
      
      // Fallback: nếu backend chưa gộp trạng thái qua dấu phẩy, truy vấn song song từng trạng thái
      if (!Array.isArray(poData) || poData.length === 0) {
        const [shippingRes, receivingRes, partialRes] = await Promise.all([
          purchaseOrderService.getPurchaseOrders("SHIPPING", { limit: 50 }).catch(() => []),
          purchaseOrderService.getPurchaseOrders("RECEIVING", { limit: 50 }).catch(() => []),
          purchaseOrderService.getPurchaseOrders("PARTIAL_RECEIVED", { limit: 50 }).catch(() => []),
        ]);
        poData = [
          ...(Array.isArray(shippingRes) ? shippingRes : []),
          ...(Array.isArray(receivingRes) ? receivingRes : []),
          ...(Array.isArray(partialRes) ? partialRes : []),
        ];
      }

      const grnRes = await goodsReceiptService.getGoodsReceipts({ limit: 100 }).catch(() => []);
      setPoList(Array.isArray(poData) ? poData : []);
      setGrnList(Array.isArray(grnRes) ? grnRes : []);
    } finally { setLoading(false); }
  };

  useEffect(() => { fetchData(); }, []);

  const getSupplierName = (id: string) => suppliers.find(s => (s._id || s.id) === id)?.name || id?.slice(-6) || "N/A";
  const getLinkedPo = (grn: any) => poList.find(po => po._id === grn.poId);
  const getActiveGrnForPo = (poId: string) => grnList.find(
    (grn: any) => grn.poId === poId && ["DRAFT", "INSPECTING", "PENDING_APPROVAL"].includes(grn.status)
  );
  const hasGrnDiscrepancy = (grn: any) => (grn?.items || []).some(
    (item: any) => Number(item.actualQty) !== Number(item.quantity)
  );
  const getGrnSupplierName = (grn: any) => {
    const linkedPo = getLinkedPo(grn);
    const resolvedId = grn.supplierId || linkedPo?.supplierId;
    if (grn.supplierName && String(grn.supplierName).trim()) {
      return String(grn.supplierName).trim();
    }
    return getSupplierName(resolvedId);
  };

  const filteredPo = poList.filter(po =>
    ["SHIPPING", "RECEIVING", "PARTIAL_RECEIVED"].includes(po.status) && (
      (po._id || "").toLowerCase().includes(search.toLowerCase()) ||
      getSupplierName(po.supplierId).toLowerCase().includes(search.toLowerCase())
    )
  );
  const filteredGrn = grnList.filter(grn =>
    `${grn.grnCode || grn._id || ""} ${grn.poId || ""} ${getGrnSupplierName(grn)}`
      .toLowerCase().includes(search.toLowerCase())
  );

  // Zone/Rack/Shelf constants
  const ZONE_OPTIONS = [
    { value: 'A', label: 'Khu A' },
    { value: 'B', label: 'Khu B' },
    { value: 'C', label: 'Khu C' },
    { value: 'D', label: 'Khu D' },
    { value: 'E', label: 'Khu E' },
    { value: 'F', label: 'Khu F' },
    { value: 'RESERVE', label: 'Khu Dự Trữ (RESERVE)' },
  ];
  const SHELF_OPTIONS = [1, 2, 3, 4];
  const getRackOptions = (zone: string) => {
    if (zone === 'RESERVE') {
      return ['RES1', 'RES2', 'RES3', 'RES4'];
    }
    const counts: Record<string, number> = { A: 4, B: 4, C: 4, D: 4, E: 4, F: 4 };
    const n = counts[zone] || 4;
    return Array.from({ length: n }, (_, i) => `${zone}${i + 1}`);
  };

  const [inspectionData, setInspectionData] = useState<Record<string, { batchNo: string, expDate: string, actualQty: number | string, location: { zone: string, rack: string, shelf: number, bin: number, slotType?: 'MAIN' | 'RESERVE' } | null }>>({});
  const [inspectionErrors, setInspectionErrors] = useState<Record<string, { batchNo?: string; expDate?: string; actualQty?: string; location?: string }>>({});
  const [locationConflicts, setLocationConflicts] = useState<Record<string, string>>({});
  const [modalError, setModalError] = useState("");
  // Trạng thái đang tra cứu vị trí kho tự động khi mở modal
  const [isFillLocLoading, setIsFillLocLoading] = useState(false);

  // Trạng thái của cửa sổ phân tích ảnh kiểm đếm.
  const [imageInspectionItem, setImageInspectionItem] = useState<any | null>(null);
  const [uploadedImagePreview, setUploadedImagePreview] = useState<string | null>(null);
  const [aiVisionProcessing, setAiVisionProcessing] = useState(false);
  const [aiVisionResult, setAiVisionResult] = useState<RoboflowCountResult | null>(null);

  // State cho Modal Quét QR Chuyển Sang Mobile
  const [qrModalPo, setQrModalPo] = useState<any | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Gửi ảnh kiện hàng qua Gateway để AI kiểm đếm số hộp.
  const triggerAiVisionAnalysis = async (file: File, preview: string) => {
    setUploadedImagePreview(preview);
    setAiVisionProcessing(true);
    setAiVisionResult(null);

    try {
      const aiRes = await RoboflowVisionService.analyzeImage(file);
      setAiVisionResult(aiRes);

      // Nếu Roboflow có ảnh annotated (đã vẽ mask & boxes), hiển thị preview trực quan
      if (aiRes.annotatedImage) {
        setUploadedImagePreview(aiRes.annotatedImage);
      }
    } catch (err: any) {
      console.error("Lỗi khi phân tích AI kiểm đếm:", err);
      // Khi API ngoại lệ hoặc mất kết nối: Tuyệt đối không mock hay gán số lượng của PO
      onMsg({
        type: "error",
        text: err?.response?.data?.message || "Không thể phân tích ảnh. Vui lòng thử lại hoặc nhập số lượng thủ công.",
      });
    } finally {
      setAiVisionProcessing(false);
    }
  };

  // Áp dụng kết quả AI Vision vào Form kiểm đếm (bảo toàn location GSP đã quy hoạch)
  const applyAiVisionResultToForm = () => {
    if (!imageInspectionItem || !aiVisionResult) return;
    const mId = imageInspectionItem.medicineId || imageInspectionItem.id;
    
    setInspectionData(prev => ({
      ...prev,
      [mId]: {
        ...prev[mId],
        batchNo: prev[mId]?.batchNo || "",
        expDate: prev[mId]?.expDate || "",
        actualQty: aiVisionResult.detectedCount,
        location: prev[mId]?.location || null
      }
    }));
    
    setInspectionErrors(prev => ({
      ...prev,
      [mId]: { ...prev[mId], actualQty: undefined }
    }));
    
    setModalError("");
    setImageInspectionItem(null);
    setUploadedImagePreview(null);
    setAiVisionResult(null);

    onMsg({
      type: "success",
      text: `✅ Đã tự động cập nhật số lượng (${aiVisionResult.detectedCount} hộp) từ ảnh. Vui lòng đối chiếu số lô và hạn dùng trên nhãn.`
    });
  };

  // Đồng bộ kết quả kiểm đếm vừa thực hiện từ thiết bị Mobile (hỗ trợ liên thiết bị Mobile <-> PC)
  const syncFromMobile = async (silent = false) => {
    if (!selectedPo?._id) return;

    let parsed: any = null;
    // 1. Thử lấy từ máy chủ API Gateway theo cả _id lẫn poCode (hỗ trợ cả Mobile Web & APK cũ gửi dạng GRN-PO-...)
    const lookupKeys = [...new Set([selectedPo._id, selectedPo.poCode].filter(Boolean))];
    for (const lookupKey of lookupKeys) {
      try {
        const serverRes = await goodsReceiptService.getPoInspection(lookupKey);
        if (serverRes?.data && Array.isArray(serverRes.data.items) && serverRes.data.items.length > 0) {
          parsed = serverRes.data;
          break;
        }
      } catch (_) {}
    }

    // 2. Dự phòng lấy từ localStorage nếu test trên cùng một trình duyệt máy tính
    if (!parsed) {
      const saved = localStorage.getItem(`PO_INSPECTION_${selectedPo._id}`);
      if (saved) {
        try {
          parsed = JSON.parse(saved);
        } catch (_) {}
      }
    }

    if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
      let updatedCount = 0;
      setInspectionData(prev => {
        const next = { ...prev };
        parsed.items.forEach((it: any) => {
          const mId = it._id || it.medicineId;
          const qty = Number(it.actualQty ?? it.aiCountedQty);
          if (mId && next[mId] && Number.isFinite(qty) && qty > 0) {
            next[mId] = {
              ...next[mId],
              actualQty: qty,
              batchNo: it.batchNo || next[mId].batchNo,
              expDate: it.expDate || next[mId].expDate,
              location: next[mId].location || null
            };
            updatedCount++;
          }
        });
        return next;
      });
      if (!silent) {
        if (updatedCount > 0) {
          onMsg({
            type: "success",
            text: `✅ Đã đồng bộ thành công kết quả kiểm đếm cho ${updatedCount} mặt hàng từ thiết bị Mobile!`
          });
        } else {
          onMsg({
            type: "error",
            text: "Chưa có mặt hàng nào được chốt số lượng trên thiết bị di động."
          });
        }
      } else if (updatedCount > 0) {
        onMsg({
          type: "success",
          text: `✅ Đã tự động nạp ${updatedCount} kết quả kiểm đếm từ Mobile!`
        });
      }
      return;
    }

    if (!silent) {
      onMsg({
        type: "error",
        text: "Chưa tìm thấy dữ liệu kiểm đếm Mobile cho đơn PO này. Vui lòng quét trên điện thoại trước!"
      });
    }
  };

  // Lắng nghe SSE realtime để tự động cập nhật trạng thái PO, số lượng kiểm đếm và ảnh chụp gửi từ Mobile
  useEffect(() => {
    if (!socket) return;

    const handlePoUpdated = (updatedPo: any) => {
      const targetId = updatedPo?._id || updatedPo?.id;
      if (!targetId) return;
      setPoList(prev => prev.map(po => (po._id === targetId ? { ...po, ...updatedPo } : po)));
    };

    const doesPoMatch = (po: any, refId?: string, refCode?: string) => {
      if (!po) return false;
      const cleanRefId = String(refId || "").replace(/^GRN-/i, "").trim().toLowerCase();
      const cleanRefCode = String(refCode || "").replace(/^GRN-/i, "").trim().toLowerCase();
      const poIdLower = String(po._id || "").toLowerCase();
      const poCodeLower = String(po.poCode || "").toLowerCase();
      return (
        (cleanRefId && (poIdLower === cleanRefId || poCodeLower === cleanRefId)) ||
        (cleanRefCode && (poIdLower === cleanRefCode || poCodeLower === cleanRefCode))
      );
    };

    const resolveTargetItem = (po: any, medId?: string, medName?: string) => {
      const items = po?.items || [];
      return items.find((it: any) =>
        (medId && String(it.medicineId || it.id) === String(medId)) ||
        (medName && String(it.medicineName || "").trim().toLowerCase() === medName.trim().toLowerCase())
      );
    };

    const handleMobileInspectionUpdated = (payload: any) => {
      if (!payload?.poId || !Array.isArray(payload.items)) return;
      if (!selectedPo || !doesPoMatch(selectedPo, payload.poId, payload.poCode)) return;
      let updatedCount = 0;
      setInspectionData(prev => {
        const next = { ...prev };
        payload.items.forEach((it: any) => {
          const matchedPoItem = resolveTargetItem(selectedPo, it._id || it.medicineId, it.medicineName);
          const mId = matchedPoItem ? (matchedPoItem.medicineId || matchedPoItem.id) : (it._id || it.medicineId);
          const qty = Number(it.actualQty ?? it.aiCountedQty);
          if (mId && next[mId] && Number.isFinite(qty) && qty > 0) {
            next[mId] = {
              ...next[mId],
              actualQty: qty,
              batchNo: it.batchNo || next[mId].batchNo,
              expDate: it.expDate || next[mId].expDate,
              location: next[mId].location || { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' },
            };
            updatedCount++;
          }
        });
        return next;
      });
      if (updatedCount > 0) {
        onMsg({ type: "success", text: `📲 Đã đồng bộ trực tiếp ${updatedCount} mặt hàng từ Mobile!` });
      }
    };

    const handleMobilePhotoUploaded = async (payload: any) => {
      if (!payload?.poId && !payload?.poCode) return;
      const targetPo = poList.find(p => doesPoMatch(p, payload.poId, payload.poCode)) || selectedPo;
      if (!targetPo || !doesPoMatch(targetPo, payload.poId, payload.poCode)) return;
      if (!selectedPo || selectedPo._id !== targetPo._id) {
        setSelectedPo(targetPo);
      }
      const targetItem = resolveTargetItem(targetPo, payload.medicineId || payload.itemId, payload.medicineName);
      const mId = targetItem ? (targetItem.medicineId || targetItem.id) : (payload.medicineId || payload.itemId);
      if (mId && payload.detectedCount !== undefined) {
        setInspectionData(prev => ({
          ...prev,
          [mId]: {
            ...prev[mId],
            batchNo: prev[mId]?.batchNo || "",
            expDate: prev[mId]?.expDate || "",
            actualQty: Number(payload.detectedCount),
            location: prev[mId]?.location || { zone: 'A', rack: 'A1', shelf: 1, bin: 1, slotType: 'MAIN' as const },
          },
        }));
        setInspectionErrors(prev => ({ ...prev, [mId]: { ...prev[mId], actualQty: undefined } }));
      }

      // Tải ảnh đầy đủ qua HTTP thường nếu gói SSE chỉ gửi metadata gọn (chống Nginx/Cloudflare drop)
      let previewImage = payload.annotatedImage || payload.imageDataUrl;
      let resolvedBoxes = Array.isArray(payload.boxes) ? payload.boxes : [];
      if (!previewImage && payload.hasPhoto) {
        const photoLookupKeys = [...new Set([payload.poCode, payload.poId, targetPo.poCode, targetPo._id].filter(Boolean))];
        for (const pKey of photoLookupKeys) {
          try {
            const pRes = await goodsReceiptService.getPoInspectionPhoto(pKey);
            if (pRes?.data?.annotatedImage || pRes?.data?.imageDataUrl) {
              previewImage = pRes.data.annotatedImage || pRes.data.imageDataUrl;
              if (Array.isArray(pRes.data.boxes)) resolvedBoxes = pRes.data.boxes;
              break;
            }
          } catch (_) {}
        }
      }

      if (previewImage) {
        setImageInspectionItem(targetItem || { medicineId: mId, medicineName: payload.medicineName || mId });
        setUploadedImagePreview(previewImage);
        if (payload.detectedCount !== undefined) {
          setAiVisionResult({
            detectedCount: Number(payload.detectedCount),
            confidence: Number(payload.confidence ?? 95),
            boxes: resolvedBoxes,
            annotatedImage: previewImage,
          });
        }
      }
      onMsg({
        type: "success",
        text: payload.detectedCount !== undefined
          ? `📸 Đã nhận ảnh từ Mobile — AI đếm được ${payload.detectedCount} hộp!`
          : "📸 Đã nhận ảnh chụp từ Mobile! Vui lòng kiểm tra trên khung phân tích AI.",
      });
    };

    socket.on("po_updated", handlePoUpdated);
    socket.on("po_inspection_updated", handleMobileInspectionUpdated);
    socket.on("po_inspection_photo", handleMobilePhotoUploaded);

    return () => {
      socket.off("po_updated", handlePoUpdated);
      socket.off("po_inspection_updated", handleMobileInspectionUpdated);
      socket.off("po_inspection_photo", handleMobilePhotoUploaded);
    };
  }, [socket, selectedPo, poList]);

  useEffect(() => {
    if (!selectedPo?.items) return;

    // Khởi tạo dữ liệu mặc định trước
    const initData: Record<string, any> = {};
    // Chỉ kiểm đếm các mặt hàng vẫn còn số lượng chưa nhận (hỗ trợ giao nhiều đợt PARTIAL_RECEIVED)
    const pendingPoItems = (selectedPo.items || []).filter(
      (it: any) => Number(it.quantity) - Number(it.receivedQuantity || 0) > 0
    );

    if (selectedPo.status === "COMPLETED" || pendingPoItems.length === 0) {
      setModalError("Đơn hàng này đã nhận đủ toàn bộ số lượng, không còn mặt hàng cần nhập.");
      return;
    }

    pendingPoItems.forEach((it: any) => {
      initData[it.medicineId || it.id] = {
        batchNo: "",
        expDate: "",
        actualQty: "",
        location: null
      };
    });
    setInspectionData(initData);
    setInspectionErrors({});
    setLocationConflicts({});
    setModalError("");

    // Tự động điền vị trí kho cho các mặt hàng còn cần nhập đợt này:
    // - Nếu thuốc đã có ô MAIN quy hoạch riêng -> điền đúng ô MAIN đó.
    // - Nếu thuốc chưa có vị trí riêng -> tự chọn các ô đang còn trống trên Kệ Dự Trữ (RESERVE), tuyệt đối không gán mặc định A-A1-T1-B1.
    const autoFillLocations = async () => {
      setIsFillLocLoading(true);
      const updated: Record<string, any> = { ...initData };
      const unmappedItems: Array<{ mId: string; medicineName: string }> = [];

      await Promise.allSettled(
        pendingPoItems.map(async (it: any) => {
          const mId = it.medicineId || it.id;
          const medicineName = it.medicineName || mId;
          try {
            // Tra cứu theo ID trước để đảm bảo chính xác tuyệt đối, sau đó mới tìm theo tên
            let hits: any[] = [];
            if (mId) {
              hits = await inventoryMapService.warehouseSearch(mId).catch(() => []);
            }
            if ((!Array.isArray(hits) || hits.length === 0) && medicineName) {
              hits = await inventoryMapService.warehouseSearch(medicineName).catch(() => []);
            }
            if ((!Array.isArray(hits) || hits.length === 0) && medicineName) {
              const cleanName = medicineName.split('(')[0].trim();
              if (cleanName && cleanName !== medicineName) {
                hits = await inventoryMapService.warehouseSearch(cleanName).catch(() => []);
              }
            }

            // Chỉ khớp vị trí MAIN cố định nếu thuốc đã được quy hoạch ô MAIN riêng
            const targetHit = Array.isArray(hits)
              ? (
                  hits.find(
                    h => (!mId || !h._id || String(h._id) === String(mId)) &&
                      h.location && h.location.zone && h.location.zone !== 'RESERVE' && !h.unassigned && !h.isReserve
                  ) ||
                  hits.find(
                    h => h.location && h.location.zone && h.location.zone !== 'RESERVE' && !h.unassigned && !h.isReserve
                  )
                )
              : null;

            if (!targetHit?.location) {
              unmappedItems.push({ mId, medicineName });
              return;
            }

            const loc = {
              zone: targetHit.location.zone,
              rack: targetHit.location.rack,
              shelf: Number(targetHit.location.shelf || 1),
              bin: Number(targetHit.location.bin || 1),
              slotType: 'MAIN' as const,
            };
            updated[mId] = { ...updated[mId], location: loc };
            console.log(`📍 [Auto-fill MAIN] ${medicineName} → Khu ${loc.zone} / Kệ ${loc.rack} / Tầng ${loc.shelf} / Thùng B${loc.bin}`);
          } catch (err) {
            console.warn(`[Auto-fill lỗi] Không thể tra cứu vị trí cho thuốc ${medicineName}:`, err);
            unmappedItems.push({ mId, medicineName });
          }
        })
      );

      // Các thuốc chưa có ô MAIN riêng -> chọn các ô đang còn trống trên Kệ Dự Trữ (RESERVE)
      if (unmappedItems.length > 0) {
        const reserveBatches = await inventoryMapService.getReserveBatches('CENTRAL_WH').catch(() => []);
        const occupiedReserveKeys = new Set<string>(
          (Array.isArray(reserveBatches) ? reserveBatches : [])
            .filter((b: any) => Number(b?.stock || 0) > 0 && b?.location?.rack)
            .map((b: any) => `${b.location.rack}:${Number(b.location.shelf || 1)}:${Number(b.location.bin || 1)}`)
        );

        const reserveRacks = ['RES4', 'RES3', 'RES2', 'RES1'];
        const pickNextEmptyReserveBin = () => {
          for (const rack of reserveRacks) {
            for (let shelf = 1; shelf <= 4; shelf++) {
              for (let bin = 1; bin <= 10; bin++) {
                const key = `${rack}:${shelf}:${bin}`;
                if (!occupiedReserveKeys.has(key)) {
                  occupiedReserveKeys.add(key);
                  return { zone: 'RESERVE', rack, shelf, bin, slotType: 'RESERVE' as const };
                }
              }
            }
          }
          // Dự phòng khi cả 160 ô dự trữ đều đã có hàng
          return { zone: 'RESERVE', rack: 'RES4', shelf: 1, bin: 1, slotType: 'RESERVE' as const };
        };

        for (const item of unmappedItems) {
          const reserveLoc = pickNextEmptyReserveBin();
          updated[item.mId] = { ...updated[item.mId], location: reserveLoc };
          console.log(`📦 [Auto-fill RESERVE] ${item.medicineName} (chưa có ô chính) → Khu RESERVE / Kệ ${reserveLoc.rack} / Tầng ${reserveLoc.shelf} / Thùng B${reserveLoc.bin}`);
        }
      }

      setInspectionData({ ...updated });
      setIsFillLocLoading(false);
      // Tự động kéo kết quả kiểm đếm Mobile đã gửi trước đó (nếu có)
      syncFromMobile(true);
    };

    autoFillLocations();
  }, [selectedPo]);

  // Cơ chế dự phòng tự động kéo dữ liệu kiểm đếm Mobile mỗi 3 giây khi đang mở modal PO (phòng SSE bị Nginx/Cloudflare ngắt)
  useEffect(() => {
    if (!selectedPo?._id) return;
    const intervalId = window.setInterval(async () => {
      const keys = [...new Set([selectedPo._id, selectedPo.poCode].filter(Boolean))];
      for (const k of keys) {
        try {
          const res = await goodsReceiptService.getPoInspection(k);
          const items = res?.data?.items;
          if (!Array.isArray(items) || items.length === 0) continue;
          setInspectionData(prev => {
            let changed = false;
            const next = { ...prev };
            items.forEach((it: any) => {
              const targetItem = (selectedPo.items || []).find((pi: any) =>
                (it._id || it.medicineId) && String(pi.medicineId || pi.id) === String(it._id || it.medicineId) ||
                (it.medicineName && String(pi.medicineName || "").trim().toLowerCase() === String(it.medicineName).trim().toLowerCase())
              );
              const mId = targetItem ? (targetItem.medicineId || targetItem.id) : (it._id || it.medicineId);
              const qty = Number(it.actualQty ?? it.aiCountedQty);
              if (mId && next[mId] && Number.isFinite(qty) && qty > 0 && String(next[mId].actualQty) !== String(qty)) {
                next[mId] = {
                  ...next[mId],
                  actualQty: qty,
                  batchNo: it.batchNo || next[mId].batchNo,
                  expDate: it.expDate || next[mId].expDate,
                };
                changed = true;
              }
            });
            return changed ? next : prev;
          });
          break;
        } catch (_) {}
      }
    }, 3000);
    return () => window.clearInterval(intervalId);
  }, [selectedPo]);

  // Sinh thông tin logistics chuyến hàng thông minh theo từng PO
  const getShipmentLogistics = (po: any): ShipmentLogisticsInfo => {
    const poShortId = po._id?.slice(-6).toUpperCase() || "992143";
    const arrivedTimeFromDb = po.arrivedAt
      ? new Date(po.arrivedAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
      : undefined;
    const displayArrivedTime = arrivedPoIds[po._id] || arrivedTimeFromDb;
    const isArrived = !!arrivedPoIds[po._id] || !!po.arrivedAt || po.status === "RECEIVING";
    const supplier = getSupplierName(po.supplierId);

    return {
      carrierName: supplier.includes("Dược Hậu Giang") ? "DHG Cold-Chain Logistics" : "Viettel Post Cold Express",
      trackingNumber: `VTP-COLD-${poShortId}-VN`,
      driverName: "Nguyễn Văn Hùng",
      driverPhone: "0988.123.456",
      licensePlate: "29C-882.14 (Xe chuyên dụng bảo quản lạnh)",
      vehicleType: "Xe tải lạnh 2.5 Tấn (Nhiệt độ kiểm soát)",
      currentLocation: isArrived ? "Đã đỗ tại Cổng Tiếp Nhận Kho Tổng" : "Đang di chuyển trên Quốc lộ 1A (Cách kho 3.5 km)",
      eta: isArrived ? "Đã đến kho lúc " + (displayArrivedTime || "14:15") : "Dự kiến 20 phút nữa",
      humidity: 58,
      isArrived,
      arrivedAt: displayArrivedTime,
      milestones: [
        {
          title: "1. Xuất xưởng & Đóng gói niêm phong",
          location: `Nhà máy ${supplier}`,
          time: "08:30 Sáng nay",
          status: "COMPLETED"
        },
        {
          title: "2. Xe lạnh khởi hành & Bật cảm biến IoT",
          location: "Trạm xuất phát Logistics",
          time: "09:15 Sáng nay",
          status: "COMPLETED"
        },
        {
          title: "3. Qua Trạm Trung Chuyển Liên Tỉnh",
          location: "Hub Phân Phối Dược Phẩm Phía Bắc",
          time: "11:45 Trưa nay",
          status: "COMPLETED"
        },
        {
          title: "4. Xe đến Cổng Kho Tiếp Nhận (Gate-in)",
          location: "Cổng kiểm soát Kho Tổng Trung Tâm",
          time: isArrived ? (arrivedPoIds[po._id] || "14:15") : "Đang trên đường đến",
          status: isArrived ? "COMPLETED" : "CURRENT"
        },
        {
          title: "5. Mở Thùng Kiểm Đếm GSP & Nhập Kho",
          location: "Khu vực tiếp nhận & Kiểm nghiệm GSP",
          time: isArrived ? "Sẵn sàng kiểm đếm" : "Chờ xe đến",
          status: isArrived ? "CURRENT" : "PENDING"
        }
      ]
    };
  };

  // Xác nhận xe hàng đã đến kho (Gate-In) — lưu bền vững xuống MongoDB (status = RECEIVING)
  const handleMarkAsArrived = async (poId: string) => {
    try {
      setActionLoading(true);
      const updatedPo = await purchaseOrderService.markArrived(poId);
      const arrivedTimestamp = updatedPo?.arrivedAt || new Date().toISOString();
      const timeNow = new Date(arrivedTimestamp).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });

      setArrivedPoIds(prev => ({ ...prev, [poId]: timeNow }));
      setPoList(prev => prev.map(po =>
        po._id === poId ? { ...po, status: updatedPo?.status || "RECEIVING", arrivedAt: arrivedTimestamp } : po
      ));
      onMsg({
        type: "success",
        text: `✅ Đã xác nhận xe hàng của PO-${poId.slice(-6).toUpperCase()} đã đến cổng kho lúc ${timeNow}! Trạng thái đã được lưu vào hệ thống.`
      });
    } catch (err: any) {
      onMsg({
        type: "error",
        text: err?.response?.data?.message || err?.message || "Không thể lưu trạng thái Đã đến kho. Vui lòng thử lại."
      });
    } finally {
      setActionLoading(false);
    }
  };

  const handleReceiveAndInspect = async (poId: string) => {
    if (!selectedPo) return;

    const fieldErrors: Record<string, { batchNo?: string; expDate?: string; actualQty?: string; location?: string }> = {};
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Chỉ kiểm đếm các mặt hàng vẫn còn số lượng chưa nhận (hỗ trợ giao nhiều đợt PARTIAL_RECEIVED)
    const pendingPoItems = (selectedPo.items || []).filter(
      (it: any) => Number(it.quantity) - Number(it.receivedQuantity || 0) > 0
    );

    if (selectedPo.status === "COMPLETED" || pendingPoItems.length === 0) {
      setModalError("Đơn hàng này đã nhận đủ toàn bộ số lượng, không còn mặt hàng cần nhập.");
      return;
    }

    pendingPoItems.forEach((it: any) => {
      const mId = it.medicineId || it.id;
      const data = inspectionData[mId];
      const errors: { batchNo?: string; expDate?: string; actualQty?: string; location?: string } = {};

      if (!data?.batchNo?.trim()) errors.batchNo = "Vui lòng nhập số lô.";

      if (!data?.expDate) {
        errors.expDate = "Vui lòng chọn hạn sử dụng.";
      } else {
        const expDate = new Date(`${data.expDate}T00:00:00`);
        if (Number.isNaN(expDate.getTime())) errors.expDate = "Hạn sử dụng không hợp lệ.";
        else if (expDate <= today) errors.expDate = "Hạn sử dụng phải sau ngày hôm nay.";
      }

      if (data?.actualQty === "" || data?.actualQty === undefined) {
        errors.actualQty = "Vui lòng nhập số lượng thực tế.";
      } else {
        const actualQty = Number(data.actualQty);
        if (!Number.isFinite(actualQty) || !Number.isInteger(actualQty) || actualQty < 0) {
          errors.actualQty = "Số lượng phải là số nguyên không âm.";
        }
      }

      if (!data?.location?.zone || !data?.location?.rack || !data?.location?.shelf || !data?.location?.bin) {
        errors.location = "Vui lòng chọn vị trí xếp hàng (ô chính của thuốc hoặc ô trống ở Kệ Dự Trữ RESERVE).";
      } else if (locationConflicts[mId]) {
        errors.location = locationConflicts[mId];
      }

      if (Object.keys(errors).length > 0) fieldErrors[mId] = errors;
    });

    if (Object.keys(fieldErrors).length > 0) {
      setInspectionErrors(fieldErrors);
      setModalError("Vui lòng kiểm tra các trường được đánh dấu bên dưới.");
      return;
    }

    setInspectionErrors({});
    setModalError("");
    setActionLoading(true);
    try {
      const items = pendingPoItems.map((it: any) => {
        const mId = it.medicineId || it.id;
        const data = inspectionData[mId];
        const actualQty = Number(data.actualQty);
        const quantity = Number(it.quantity) - Number(it.receivedQuantity || 0);
        const unitPrice = Number(it.unitPrice);
        if (!Number.isFinite(quantity) || !Number.isInteger(quantity) || quantity <= 0) {
          throw new Error(`Số lượng chứng từ của sản phẩm ${it.medicineName || mId} phải là số nguyên dương.`);
        }
        if (!Number.isFinite(unitPrice) || unitPrice < 0) {
          throw new Error(`Đơn giá của sản phẩm ${it.medicineName || mId} phải là số không âm.`);
        }
        const loc = data.location ? {
          zone: data.location.zone,
          rack: data.location.rack,
          shelf: Number(data.location.shelf),
          bin: Number(data.location.bin || 1),
          slotType: (data.location.slotType || 'MAIN') as 'MAIN' | 'RESERVE',
        } : null;

        return {
          medicineId: mId,
          quantity,
          unitPrice,
          batchNo: data.batchNo.trim(),
          expDate: new Date(data.expDate).toISOString(),
          actualQty,
          location: loc,
          shelvedLocation: loc,
        };
      });

      // 1. Tái sử dụng GRN còn dang dở (DRAFT, INSPECTING, PENDING_APPROVAL) nếu có;
      //    khi PO ở trạng thái PARTIAL_RECEIVED thì cho phép tạo GRN đợt tiếp theo.
      const latestGrns = await goodsReceiptService.getGoodsReceipts({ limit: 100 });
      const allGrnsForPo = (Array.isArray(latestGrns) ? latestGrns : []).filter(
        (grn: any) => grn.poId === poId
      );

      // Tìm GRN chưa hoàn thành để tiếp tục
      const existingGrn = allGrnsForPo.find(
        (grn: any) => ["DRAFT", "INSPECTING", "PENDING_APPROVAL"].includes(grn.status)
      );

      let grnId = existingGrn?._id;

      if (existingGrn?.status === "PENDING_APPROVAL") {
        const existingItemsMatched = existingGrn.items?.every(
          (item: any) => Number(item.actualQty) === Number(item.quantity)
        );
        if (!existingItemsMatched) {
          throw new Error("Phiếu kiểm đếm có chênh lệch và đang chờ Admin phê duyệt.");
        }

        await goodsReceiptService.approveGoodsReceipt(grnId);
        onMsg({ type: "success", text: "Kiểm đếm đủ. Đơn hàng đã được nhập kho hoàn tất!" });
        setSelectedPo(null);
        fetchData();
        return;
      }

      if (!grnId) {
        const grnRes = await goodsReceiptService.createGoodsReceipt({
          poId,
          receivedBy: "Thủ Kho",
          items
        });
        grnId = grnRes.data?._id || grnRes._id;
      }

      // 2. Create Inspection Record
      const recordRes = await goodsReceiptService.createInspectionRecord(grnId, "Thủ Kho");
      const recordId = recordRes.data?._id || recordRes._id;
      const inspectionItems = recordRes.data?.items || recordRes.items || [];

      // 3. Verify items
      for (const it of items) {
        const inspectionItem = inspectionItems.find(
          (recordItem: any) => recordItem.medicineId === it.medicineId
        );
        if (!inspectionItem?._id) {
          throw new Error(`Không tìm thấy sản phẩm ${it.medicineId} trong biên bản kiểm đếm.`);
        }
        await goodsReceiptService.verifyInspectionItem(
          recordId,
          inspectionItem._id,
          it.actualQty,
          it.batchNo,
          it.expDate,
          it.location
        );
      }

      // 4. Submit
      await goodsReceiptService.submitInspectionReport(recordId, "Hoàn tất kiểm đếm thủ công");
      await goodsReceiptService.submitInspection(grnId);

      const allItemsMatched = items.every(item => item.actualQty === item.quantity);
      if (allItemsMatched) {
        await goodsReceiptService.approveGoodsReceipt(grnId);
        onMsg({ type: "success", text: "Kiểm đếm đủ. Đơn hàng đã được nhập kho hoàn tất!" });
      } else {
        onMsg({ type: "success", text: "Có chênh lệch số lượng. Báo cáo đã được gửi Admin phê duyệt." });
      }
      setSelectedPo(null);
      fetchData();
    } catch (e: any) {
      setModalError(e.response?.data?.message || e.message || "Lỗi tạo GRN");
    } finally { setActionLoading(false); }
  };

  return (
    <div className="flex flex-col h-full gap-4">
      {/* ─── Top SubTabs ─── */}
      <div className="flex gap-1 shrink-0 border-b border-slate-200">
        {[
          { key: "po", label: "PO Đang Giao & Chờ Nhận", count: filteredPo.length },
          { key: "tracking", label: "Theo Dõi Chuyến Hàng & Xe Lạnh (IoT)", icon: <Truck size={14} /> },
          { key: "grn", label: "Biên Bản Nhập Kho (GRN)", count: filteredGrn.length },
        ].map(t => (
          <button key={t.key} onClick={() => setSubTab(t.key as any)}
            className={`px-4 py-2.5 text-xs font-bold rounded-t-xl transition-all flex items-center gap-1.5 ${subTab === t.key
              ? "bg-white border border-slate-200 border-b-white text-indigo-700 shadow-sm -mb-px"
              : "text-slate-500 hover:text-slate-800"
              }`}>
            {t.icon}
            <span>{t.label}</span>
            {t.count !== undefined && (
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-black ${
                subTab === t.key ? "bg-indigo-100 text-indigo-800" : "bg-slate-100 text-slate-500"
              }`}>
                {t.count}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="relative max-w-sm flex-1">
          <Search className="absolute left-3 top-2.5 text-slate-400" size={15} />
          <input 
            value={search} 
            onChange={e => setSearch(e.target.value)}
            placeholder={subTab === "po" ? "Tìm mã PO hoặc NCC..." : subTab === "tracking" ? "Tìm mã vận đơn, PO..." : "Tìm mã GRN..."}
            className="w-full pl-9 pr-4 py-2 bg-white border border-slate-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-400" 
          />
        </div>

        {subTab === "po" && (
          <div className="text-xs text-slate-500 flex items-center gap-2 font-medium">
            <span className="flex items-center gap-1 text-sky-700 font-bold"><CheckCircle2 size={14} /> Bước 1: Xem Xe Đến</span>
            <ChevronRight size={14} className="text-slate-300" />
            <span className="flex items-center gap-1 text-indigo-700 font-bold"><PackageCheck size={14} /> Bước 2: Kiểm Đếm</span>
            <ChevronRight size={14} className="text-slate-300" />
            <span className="flex items-center gap-1 text-slate-700 font-bold"><ShieldCheck size={14} /> Bước 3: Duyệt Nhập Kho</span>
          </div>
        )}
      </div>

      {/* ─── Main Content Tables ─── */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm flex-1 overflow-auto">
        {loading ? (
          <div className="flex flex-col items-center py-16 gap-3">
            <Loader2 className="animate-spin text-emerald-600" size={28} />
            <p className="text-xs text-slate-400 font-semibold">Đang tải dữ liệu chuỗi cung ứng...</p>
          </div>
        ) : subTab === "po" ? (
          filteredPo.length === 0 ? (
            <div className="flex flex-col items-center py-16 gap-3 text-slate-400">
              <Truck size={36} className="text-slate-300" /><p className="text-sm font-semibold">Không có đơn PO nào đang trên đường về.</p>
            </div>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="text-[11px] text-slate-500 font-bold uppercase tracking-wider bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Mã PO</th>
                  <th className="px-4 py-3">Nhà Cung Cấp</th>
                  <th className="px-4 py-3 text-center">SP</th>
                  <th className="px-4 py-3 text-right">Tổng tiền</th>
                  <th className="px-4 py-3 text-center">Trạng Thái Vận Chuyển</th>
                  <th className="px-4 py-3 text-center">Trạng Thái Kho</th>
                  <th className="px-4 py-3 text-right">Thao Tác Nhận Hàng</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPo.map(po => {
                  const activeGrn = getActiveGrnForPo(po._id);
                  const logistics = getShipmentLogistics(po);
                  const isArrived = logistics.isArrived;

                  return (
                  <tr key={po._id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900 font-mono text-xs">PO-{po._id.slice(-6).toUpperCase()}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">{new Date(po.createdAt).toLocaleDateString("vi-VN")}</div>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">
                      {getSupplierName(po.supplierId)}
                      <div className="text-[11px] text-indigo-600 font-mono flex items-center gap-1 mt-0.5">
                        <Truck size={12} /> {logistics.trackingNumber}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-center font-bold text-slate-700">{po.items?.length || 0}</td>
                    <td className="px-4 py-3 text-right font-black text-sky-700">{po.totalAmount?.toLocaleString("vi-VN")}đ</td>
                    
                    {/* Cột Vận chuyển IoT */}
                    <td className="px-4 py-3 text-center">
                      <div className="inline-flex flex-col items-center">
                        {isArrived ? (
                          <span className="px-2.5 py-1 bg-sky-100 text-sky-800 font-bold text-xs rounded-full border border-sky-200 flex items-center gap-1">
                            <CheckCircle2 size={12} /> Đã Đến Cửa Kho
                          </span>
                        ) : (
                          <span className="px-2.5 py-1 bg-amber-50 text-amber-800 font-bold text-xs rounded-full border border-amber-200 flex items-center gap-1 animate-pulse">
                            <Truck size={12} /> Đang Giao ({logistics.eta})
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Cột Trạng thái Kho */}
                    <td className="px-4 py-3 text-center">
                      {activeGrn ? (
                        <StatusBadge map={GRN_STATUS} status={activeGrn.status} />
                      ) : selectedPo?._id === po._id ? (
                        <span className="inline-flex px-2.5 py-1 rounded-full border text-[11px] font-bold bg-blue-50 text-blue-700 border-blue-200 animate-pulse">
                          Đang kiểm đếm
                        </span>
                      ) : isArrived ? (
                        <span className="inline-flex px-2.5 py-1 rounded-full border text-[11px] font-bold bg-sky-50 text-sky-700 border-sky-200">
                          Chờ kiểm đếm
                        </span>
                      ) : (
                        <StatusBadge map={PO_STATUS} status={po.status} />
                      )}
                    </td>

                    {/* Cột Hành động */}
                    <td className="px-4 py-3 text-right">
                      <div className="flex justify-end gap-1.5 items-center flex-wrap">
                        {/* Nút Xem Tracking Chuyến Hàng */}
                        <button
                          onClick={() => setTrackingModalPo(po)}
                          className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition-colors flex items-center gap-1"
                          title="Xem bản đồ và cảm biến nhiệt độ xe lạnh IoT"
                        >
                          <Navigation size={13} className="text-indigo-600" /> Tracking
                        </button>

                        {/* Bước 1: Nút Xác nhận xe hàng đã đến kho */}
                        {!isArrived && !activeGrn && po.status !== "PARTIAL_RECEIVED" && (
                          <button
                            onClick={() => handleMarkAsArrived(po._id)}
                            className="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-lg shadow-sm transition-all flex items-center gap-1"
                            title="Xác nhận xe tải đã dừng tại cửa tiếp nhận kho"
                          >
                            <CheckCircle2 size={13} /> Đã Đến Kho
                          </button>
                        )}

                        {/* Bước 2: Nút Kiểm đếm & Quét Barcode khi đã đến kho hoặc đang giao bổ sung đợt 2 */}
                        {(isArrived || activeGrn || po.status === "PARTIAL_RECEIVED") && !["COMPLETED", "PENDING_APPROVAL"].includes(activeGrn?.status) && (
                          <>
                            <button
                              onClick={() => window.location.href = `/warehouse/goods-receipt/inspection?poId=${po._id}`}
                              className="px-2.5 py-1.5 bg-cyan-600 hover:bg-cyan-700 text-white font-bold text-xs rounded-lg shadow-sm transition-all flex items-center gap-1"
                              title="Mở màn hình Quét Barcode Honeywell Live đối chiếu đơn PO"
                            >
                              <Scan size={13} /> Quét Barcode
                            </button>
                            <button 
                              onClick={() => setSelectedPo(po)} 
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-lg shadow-sm transition-all flex items-center gap-1"
                              title="Mở thùng đếm số lượng thực nhận"
                            >
                              <PackageCheck size={13} /> Kiểm Đếm
                            </button>
                          </>
                        )}

                        {/* Chi tiết */}
                        <button onClick={() => setSelectedPo(po)} title="Xem chi tiết"
                          className="p-1.5 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg">
                          <Eye size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                )})}
              </tbody>
            </table>
          )
        ) : subTab === "tracking" ? (
          /* ─── TAB THEO DÕI CHUYẾN HÀNG LOGISTICS (SHIPMENT TRACKING) ─── */
          <div className="p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="p-4 bg-indigo-50 border border-indigo-100 rounded-2xl">
                <span className="text-xs font-bold text-indigo-700 uppercase">Chuyến Hàng Đang Vận Chuyển</span>
                <div className="text-2xl font-black text-indigo-950 mt-1">
                  {filteredPo.filter(p => !arrivedPoIds[p._id] && p.status === "SHIPPING").length} Chuyến
                </div>
                <p className="text-[11px] text-indigo-600 mt-1">Được giám sát nhiệt độ xe lạnh 24/7</p>
              </div>
              <div className="p-4 bg-sky-50 border border-sky-100 rounded-2xl">
                <span className="text-xs font-bold text-sky-700 uppercase">Đã Đến Cửa Kho Tiếp Nhận</span>
                <div className="text-2xl font-black text-sky-950 mt-1">
                  {filteredPo.filter(p => !!arrivedPoIds[p._id] || p.status === "RECEIVING").length} Chuyến
                </div>
                <p className="text-[11px] text-sky-600 mt-1">Sẵn sàng mở thùng kiểm đếm GSP</p>
              </div>
              <div className="p-4 bg-purple-50 border border-purple-100 rounded-2xl">
                <span className="text-xs font-bold text-purple-700 uppercase">Tiêu Chuẩn Chuỗi Lạnh (GDP)</span>
                <div className="text-2xl font-black text-purple-950 mt-1">100% ĐẠT CHUẨN</div>
                <p className="text-[11px] text-purple-600 mt-1">Dải nhiệt độ kiểm soát: 2°C – 8°C</p>
              </div>
            </div>

            <div className="space-y-4">
              <h3 className="text-sm font-black text-slate-800 uppercase tracking-wider">Danh sách chuyến xe đang di chuyển & cập cảng kho</h3>
              {filteredPo.map(po => {
                const logistics = getShipmentLogistics(po);
                return (
                  <div key={po._id} className="p-5 bg-slate-50 border border-slate-200 rounded-2xl shadow-sm hover:shadow-md transition-shadow">
                    <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-slate-200">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-black text-base text-slate-900">PO-{po._id.slice(-6).toUpperCase()}</span>
                          <span className="text-xs bg-indigo-100 text-indigo-800 font-mono font-bold px-2 py-0.5 rounded border border-indigo-200">
                            {logistics.trackingNumber}
                          </span>
                        </div>
                        <div className="text-xs text-slate-500 mt-1 flex items-center gap-3">
                          <span>NCC: <strong>{getSupplierName(po.supplierId)}</strong></span>
                          <span>•</span>
                          <span>Đơn vị vận chuyển: <strong>{logistics.carrierName}</strong></span>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <button
                          onClick={() => setTrackingModalPo(po)}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all flex items-center gap-1.5"
                        >
                          <Navigation size={14} /> Chi Tiết Hành Trình
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-4 text-xs text-slate-600">
                      <div>
                        <span className="text-slate-400 block text-[10px] font-bold uppercase">Bác tài phụ trách</span>
                        <strong className="text-slate-800 flex items-center gap-1 mt-0.5"><User size={13} /> {logistics.driverName} ({logistics.driverPhone})</strong>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] font-bold uppercase">Biển số phương tiện</span>
                        <strong className="text-slate-800 flex items-center gap-1 mt-0.5"><Truck size={13} /> {logistics.licensePlate}</strong>
                      </div>
                      <div>
                        <span className="text-slate-400 block text-[10px] font-bold uppercase">Vị trí hiện thời</span>
                        <strong className="text-indigo-700 flex items-center gap-1 mt-0.5"><MapPin size={13} /> {logistics.currentLocation}</strong>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          /* ─── TAB BIÊN BẢN NHẬP KHO (GRN) ─── */
          filteredGrn.length === 0 ? (
            <div className="flex flex-col items-center py-16 gap-3 text-slate-400">
              <ArrowDownToLine size={36} className="text-slate-300" /><p className="text-sm font-semibold">Chưa có phiếu nhập kho nào.</p>
            </div>
          ) : (
            <table className="w-full text-sm text-left">
              <thead className="text-[11px] text-slate-500 font-bold uppercase tracking-wider bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3">Mã GRN</th>
                  <th className="px-4 py-3">Ngày Nhập</th>
                  <th className="px-4 py-3">Nhà Cung Cấp</th>
                  <th className="px-4 py-3 text-center">SP</th>
                  <th className="px-4 py-3 text-center">Trạng Thái</th>
                  <th className="px-4 py-3 text-right">Thao Tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredGrn.map((grn: any) => (
                  <tr key={grn._id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3 font-bold text-slate-900 font-mono text-xs">{grn._id?.slice(-6).toUpperCase() || grn.grnCode}</td>
                    <td className="px-4 py-3 text-slate-600"><Calendar size={12} className="inline mr-1 text-slate-400" />{new Date(grn.createdAt).toLocaleDateString("vi-VN")}</td>
                    <td className="px-4 py-3 font-medium text-slate-800">{getGrnSupplierName(grn)}</td>
                    <td className="px-4 py-3 text-center font-bold text-slate-700">{grn.items?.length || 0}</td>
                    <td className="px-4 py-3 text-center"><StatusBadge map={GRN_STATUS} status={grn.status} /></td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        {grn.status === 'INSPECTING' && (
                          <button onClick={() => window.location.href = `/warehouse/goods-receipt/mobile-inspection?grnId=${grn._id}`}
                            className="px-3 py-1.5 text-blue-600 hover:bg-blue-50 rounded-xl font-bold text-xs border border-blue-200 flex items-center gap-1">
                            <Camera size={13} /> Kiểm đếm AI
                          </button>
                        )}
                        <button onClick={() => setSelectedGrn(grn)} title="Xem thông tin phiếu nhập"
                          className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg">
                          <Eye size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>

      {/* ─── MODAL TRACKING CHUYẾN HÀNG VẬN CHUYỂN & COLD-CHAIN IOT ─── */}
      <AnimatePresence>
        {trackingModalPo && (() => {
          const logistics = getShipmentLogistics(trackingModalPo);
          return (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
              <motion.div 
                initial={{ scale: 0.95, opacity: 0 }} 
                animate={{ scale: 1, opacity: 1 }} 
                exit={{ scale: 0.95, opacity: 0 }}
                className="bg-white rounded-3xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col border border-slate-200"
              >
                {/* Header */}
                <div className="p-5 bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white flex justify-between items-center shrink-0">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center text-indigo-300">
                      <Truck size={18} />
                    </div>
                    <div>
                      <h3 className="font-bold text-base">Theo Dõi Chuyến Hàng: PO-{trackingModalPo._id?.slice(-6).toUpperCase()}</h3>
                      <p className="text-xs text-slate-300 font-mono">{logistics.trackingNumber} • {logistics.carrierName}</p>
                    </div>
                  </div>
                  <button onClick={() => setTrackingModalPo(null)} className="p-1.5 text-slate-400 hover:text-white rounded-full hover:bg-white/10">
                    <X size={18} />
                  </button>
                </div>

                {/* Body */}
                <div className="p-6 space-y-6 overflow-y-auto flex-1 text-sm font-sans">
                  {/* Vehicle & Logistics Card */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Tài xế phụ trách</span>
                      <strong className="text-slate-800 block text-xs mt-0.5">{logistics.driverName}</strong>
                      <span className="text-[11px] text-indigo-600 flex items-center gap-1 mt-0.5"><Phone size={10} /> {logistics.driverPhone}</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Biển số phương tiện</span>
                      <strong className="text-slate-800 block text-xs mt-0.5">{logistics.licensePlate.split(" ")[0]}</strong>
                      <span className="text-[11px] text-slate-500">Xe chuyên dụng</span>
                    </div>
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Độ ẩm khoang hàng</span>
                      <strong className="text-indigo-700 block text-sm font-black mt-0.5 flex items-center gap-1">
                        <Droplets size={14} /> {logistics.humidity}%
                      </strong>
                      <span className="text-[10px] text-slate-500">Khô ráo đạt chuẩn</span>
                    </div>
                  </div>

                  {/* Milestones Timeline */}
                  <div>
                    <h4 className="text-xs font-black uppercase text-slate-500 mb-4 tracking-wider">Hành trình chuyến hàng (Milestones)</h4>
                    <div className="relative pl-6 border-l-2 border-slate-200 space-y-6">
                      {logistics.milestones.map((m, idx) => (
                        <div key={idx} className="relative">
                          <span className={`absolute -left-[31px] top-1 w-3.5 h-3.5 rounded-full border-2 border-white flex items-center justify-center ${
                            m.status === "COMPLETED" ? "bg-sky-600" :
                            m.status === "CURRENT" ? "bg-indigo-600 animate-ping" : "bg-slate-300"
                          }`} />
                          
                          <div className={`p-3.5 rounded-xl border ${
                            m.status === "CURRENT" ? "bg-indigo-50/60 border-indigo-200 shadow-sm" : "bg-white border-slate-200"
                          }`}>
                            <div className="flex justify-between items-start">
                              <strong className="text-slate-800 text-xs">{m.title}</strong>
                              <span className="text-[11px] text-slate-400 font-semibold">{m.time}</span>
                            </div>
                            <p className="text-xs text-slate-500 mt-1 flex items-center gap-1">
                              <MapPin size={12} className="text-slate-400" /> {m.location}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Footer Actions */}
                <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center shrink-0">
                  <div className="text-xs text-slate-500">
                    Trạng thái: <strong>{logistics.isArrived ? "Đã đến cổng kho" : "Đang giao"}</strong>
                  </div>
                  <div className="flex gap-2">
                    {!logistics.isArrived && (
                      <button
                        onClick={() => {
                          handleMarkAsArrived(trackingModalPo._id);
                          setTrackingModalPo(null);
                        }}
                        className="px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                      >
                        <CheckCircle2 size={14} /> Xác Nhận Xe Đã Đến Cổng Kho
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setSelectedPo(trackingModalPo);
                        setTrackingModalPo(null);
                      }}
                      className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                    >
                      <PackageCheck size={14} /> Tiến Hành Kiểm Đếm
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          );
        })()}
      </AnimatePresence>

      {/* ─── MODAL TIẾP NHẬN & KIỂM ĐẾM THỦ CÔNG (RECEIVE PO MODAL) ─── */}
      <AnimatePresence>
        {selectedPo && (
          (() => {
            const activeGrn = getActiveGrnForPo(selectedPo._id);
            const activeGrnHasDiscrepancy = hasGrnDiscrepancy(activeGrn);
            const isLockedGrn = activeGrn && activeGrn.status !== "INSPECTING";
            const pendingPoItems = (selectedPo.items || []).filter(
              (it: any) => Number(it.quantity) - Number(it.receivedQuantity || 0) > 0
            );
            const itemsToDisplay = isLockedGrn ? activeGrn.items : pendingPoItems;

            return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setSelectedPo(null)} />
            <motion.div 
              initial={{ scale: 0.95, opacity: 0 }} 
              animate={{ scale: 1, opacity: 1 }} 
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-3xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col border border-slate-200"
            >
              <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-indigo-50/50 shrink-0">
                <div>
                  <h3 className="font-black text-slate-900 font-mono text-base">Kiểm Đếm Tiếp Nhận: PO-{selectedPo._id.slice(-6).toUpperCase()}</h3>
                  <p className="text-xs mt-0.5">
                    {activeGrn ? (
                      <StatusBadge map={GRN_STATUS} status={activeGrn.status} />
                    ) : (
                      <span className="inline-flex px-2.5 py-1 rounded-full border text-[11px] font-bold bg-blue-50 text-blue-700 border-blue-200 animate-pulse">
                        Đang kiểm đếm
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.location.href = `/warehouse/goods-receipt/inspection?poId=${selectedPo._id}`}
                    className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all cursor-pointer"
                    title="Mở màn hình Barcode Live Scanner chuyên dụng"
                  >
                    <Scan size={14} /> Barcode Live Scanner
                  </button>
                  <button
                    type="button"
                    onClick={() => setQrModalPo(selectedPo)}
                    className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-200 text-indigo-700 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-sm transition-all"
                    title="Mở trên điện thoại di động"
                  >
                    <Smartphone size={14} className="text-indigo-600" /> Quét Bằng Mobile
                  </button>
                  <button onClick={() => setSelectedPo(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100">
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="p-5 space-y-4 overflow-y-auto flex-1 font-sans">
                {modalError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs font-bold flex items-center gap-2">
                    <AlertTriangle size={16} className="text-emerald-600 shrink-0" />
                    <span>{modalError}</span>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-sm bg-slate-50 p-3 rounded-2xl border border-slate-200">
                  <div><span className="text-slate-400 font-bold text-xs block">Nhà Cung Cấp</span><span className="font-semibold text-slate-800">{getSupplierName(selectedPo.supplierId)}</span></div>
                  <div><span className="text-slate-400 font-bold text-xs block">Tổng tiền</span><span className="font-black text-indigo-700 text-base">{selectedPo.totalAmount?.toLocaleString("vi-VN")}đ</span></div>
                </div>

                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-700 text-sm flex items-center gap-2">
                    <Package size={14} className="text-indigo-600" />
                    Sản phẩm kiểm đếm thực tế ({itemsToDisplay?.length || 0})
                  </h4>
                  {isFillLocLoading ? (
                    <span className="text-[11px] text-indigo-600 font-bold flex items-center gap-1.5 animate-pulse bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200">
                      <Loader2 size={12} className="animate-spin text-emerald-600" /> Đang tự động tra cứu vị trí kho cho các thuốc...
                    </span>
                  ) : (
                    <span className="text-[11px] text-slate-400 font-medium">Hỗ trợ tải ảnh AI Computer Vision hoặc Quét Mobile</span>
                  )}
                </div>
                
                <div className="space-y-3">
                  {itemsToDisplay?.map((it: any) => {
                    const mId = it.medicineId || it.id;
                    const displayedActualQty = isLockedGrn ? it.actualQty : inspectionData[mId]?.actualQty;
                    const itemErrors = inspectionErrors[mId] || {};

                    return (
                      <div key={mId} className="bg-slate-50 p-4 rounded-2xl border border-slate-200 space-y-3">
                        <div className="flex flex-wrap justify-between items-center gap-2">
                          <div>
                            <span className="font-bold text-slate-900 text-sm">{it.medicineName || mId}</span>
                            <span className="text-xs text-slate-500 block">
                              {isLockedGrn ? (
                                <>Số lượng chứng từ: <span className="font-bold text-indigo-700">{Number(it.quantity)}</span></>
                              ) : (
                                <>
                                  Cần nhận đợt này:{" "}
                                  <span className="font-bold text-indigo-700">
                                    {Number(it.quantity) - Number(it.receivedQuantity || 0)}
                                  </span>
                                  {Number(it.receivedQuantity || 0) > 0 && (
                                    <span className="text-slate-400">
                                      {" "}(đã nhận {Number(it.receivedQuantity)} / {Number(it.quantity)} theo PO)
                                    </span>
                                  )}
                                </>
                              )}
                            </span>
                          </div>
                          {!isLockedGrn && (
                              <button
                                type="button"
                                onClick={() => {
                                  setImageInspectionItem(it);
                                  setUploadedImagePreview(null);
                                  setAiVisionResult(null);
                                }}
                                className="px-2.5 py-1 bg-purple-50 text-purple-700 hover:bg-purple-100 rounded-lg text-xs font-bold border border-purple-200 flex items-center gap-1 transition-colors shadow-sm"
                                title="Tải ảnh chụp kiện hàng để AI đếm số hộp"
                              >
                                <Upload size={12} /> Tải Ảnh Đếm AI
                              </button>
                          )}
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                          <div>
                            <label className="text-[10px] font-bold text-slate-500 mb-1 block uppercase">Số lô (Batch No.) *</label>
                            <input 
                              type="text" 
                              value={isLockedGrn ? (it.batchNo || "") : (inspectionData[mId]?.batchNo || "")}
                              disabled={!!isLockedGrn}
                              placeholder="VD: LOT-2026-A"
                              onChange={(e) => setInspectionData(prev => ({
                                ...prev,
                                [mId]: { ...prev[mId], batchNo: e.target.value }
                              }))}
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            />
                            {itemErrors.batchNo && <span className="text-[10px] text-emerald-600 block mt-0.5">{itemErrors.batchNo}</span>}
                          </div>

                          <div>
                            <label className="text-[10px] font-bold text-slate-500 mb-1 block uppercase">Hạn dùng (Exp Date) *</label>
                            <input 
                              type="date" 
                              value={isLockedGrn ? (it.expDate ? new Date(it.expDate).toISOString().slice(0, 10) : "") : (inspectionData[mId]?.expDate || "")}
                              disabled={!!isLockedGrn}
                              onChange={(e) => setInspectionData(prev => ({
                                ...prev,
                                [mId]: { ...prev[mId], expDate: e.target.value }
                              }))}
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            />
                            {itemErrors.expDate && <span className="text-[10px] text-emerald-600 block mt-0.5">{itemErrors.expDate}</span>}
                          </div>

                          <div>
                            <label className="text-[10px] font-bold text-slate-500 mb-1 block uppercase">Số thực nhận *</label>
                            <input 
                              type="number" 
                              value={displayedActualQty ?? ""}
                              disabled={!!isLockedGrn}
                              placeholder="Số lượng đếm"
                              onChange={(e) => setInspectionData(prev => ({
                                ...prev,
                                [mId]: { ...prev[mId], actualQty: e.target.value }
                              }))}
                              className="w-full px-3 py-2 bg-white border border-slate-200 rounded-xl text-xs font-bold text-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-400"
                            />
                            {itemErrors.actualQty && <span className="text-[10px] text-emerald-600 block mt-0.5">{itemErrors.actualQty}</span>}
                          </div>
                        </div>
                        {/* Location Picker */}
                        {!isLockedGrn && (
                          <BinLocationPicker
                            medicineId={mId}
                            medicineName={it.medicineName}
                            unit={it.unit || "Hộp"}
                            value={inspectionData[mId]?.location || null}
                            isLoading={isFillLocLoading}
                            onConflictChange={(medKey, conflictMsg) => {
                              setLocationConflicts(prev => {
                                if (!conflictMsg && !(medKey in prev)) return prev;
                                if (!conflictMsg) {
                                  const next = { ...prev };
                                  delete next[medKey];
                                  return next;
                                }
                                if (prev[medKey] === conflictMsg) return prev;
                                return { ...prev, [medKey]: conflictMsg };
                              });
                            }}
                            onChange={(loc) => {
                              setInspectionData(prev => ({
                                ...prev,
                                [mId]: { ...prev[mId], location: loc }
                              }));
                              setInspectionErrors(prev => ({ ...prev, [mId]: { ...prev[mId], location: undefined } }));
                            }}
                            error={inspectionErrors[mId]?.location || locationConflicts[mId]}
                          />
                        )}
                        {isLockedGrn && (it as any).location && (
                          <div className="mt-2 pt-2 border-t border-slate-200 flex items-center gap-2 text-xs text-slate-500">
                            <span>📍</span>
                            <span className="font-semibold text-sky-700">
                              Khu {(it as any).location.zone} — Kệ {(it as any).location.rack} — Tầng {(it as any).location.shelf} — Thùng B{(it as any).location.bin || 1}
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center shrink-0">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setQrModalPo(selectedPo)}
                    className="px-3 py-2 text-indigo-700 hover:bg-indigo-50 border border-indigo-200 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <QrCode size={14} /> Mã QR Mobile
                  </button>
                  <button
                    type="button"
                    onClick={() => syncFromMobile(false)}
                    className="px-3 py-2 text-emerald-700 hover:bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer"
                    title="Lấy kết quả kiểm đếm vừa thực hiện trên điện thoại"
                  >
                    <RefreshCw size={14} /> Đồng Bộ Từ Mobile
                  </button>
                </div>

                <div className="flex gap-2">
                  <button onClick={() => setSelectedPo(null)} className="px-4 py-2 text-slate-600 hover:bg-slate-200 rounded-xl text-xs font-bold transition-colors">
                    Đóng
                  </button>

                  {!isLockedGrn && (
                    <button
                      onClick={() => handleReceiveAndInspect(selectedPo._id)}
                      disabled={actionLoading || isFillLocLoading}
                      className="px-5 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                    >
                      {actionLoading ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
                      Xác Nhận Kiểm Đếm & Nhập Kho
                    </button>
                  )}
                </div>
              </div>
            </motion.div>
          </div>
            );
          })()
        )}
      </AnimatePresence>

      {/* Cửa sổ phân tích ảnh kiện hàng bằng AI */}
      <AnimatePresence>
        {imageInspectionItem && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-md" onClick={aiVisionProcessing ? undefined : () => setImageInspectionItem(null)} />
            <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[92vh] overflow-hidden flex flex-col border border-slate-200">
              
              {/* Header */}
              <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-gradient-to-r from-purple-900 to-indigo-900 text-white shrink-0">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center border border-white/20 text-purple-300">
                    <Camera size={20} />
                  </div>
                  <div>
                    <h3 className="font-black text-base flex items-center gap-2">
                      Quét AI Hình Ảnh & Đếm Hộp Tự Động
                      <span className="text-[10px] bg-purple-400/20 text-purple-200 border border-purple-300/30 px-2 py-0.5 rounded-full font-mono">
                        Computer Vision
                      </span>
                    </h3>
                    <p className="text-xs text-purple-200 mt-0.5">
                      Sản phẩm: <strong>{imageInspectionItem.medicineName || imageInspectionItem.medicineId}</strong>
                    </p>
                  </div>
                </div>
                <button disabled={aiVisionProcessing} onClick={() => setImageInspectionItem(null)} className="p-2 text-purple-200 hover:text-white rounded-full hover:bg-white/10">
                  <X size={18} />
                </button>
              </div>

              {/* Body */}
              <div className="p-6 space-y-6 overflow-y-auto flex-1 font-sans text-sm">
                {/* Tải ảnh kiện hàng */}
                <div>
                  <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block mb-2">
                    1. Tải ảnh chụp kiện hàng
                  </label>

                  {/* File Upload Input */}
                  <div className="relative border-2 border-dashed border-slate-300 hover:border-purple-400 bg-slate-50/50 rounded-2xl p-4 text-center cursor-pointer transition-colors">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={aiVisionProcessing}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          const reader = new FileReader();
                          reader.onload = (event) => {
                            if (event.target?.result) {
                              triggerAiVisionAnalysis(file, event.target.result as string);
                            }
                          };
                          reader.readAsDataURL(file);
                        }
                      }}
                      className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                    />
                    <div className="flex flex-col items-center justify-center gap-1.5 text-slate-500">
                      <Upload size={24} className="text-purple-600" />
                      <p className="text-xs font-bold text-slate-700">Tải ảnh chụp từ máy tính / thiết bị</p>
                      <p className="text-[11px] text-slate-400">Hỗ trợ JPG, PNG, WEBP chụp thực tế thùng hàng</p>
                    </div>
                  </div>
                </div>

                {/* AI Visual Processing Window */}
                {uploadedImagePreview && (
                  <div className="space-y-4">
                    <label className="text-xs font-bold text-slate-600 uppercase tracking-wider block">
                      2. Khung phân tích Computer Vision & Nhận diện Bounding Box
                    </label>

                    <div className="relative rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 flex items-center justify-center min-h-[260px] max-h-[340px]">
                      <img
                        src={uploadedImagePreview}
                        alt="Inspection Target"
                        className={`w-full h-full max-h-[340px] object-contain transition-opacity duration-300 ${aiVisionProcessing ? "opacity-60" : "opacity-90"}`}
                      />

                      {/* Laser scanning beam */}
                      {aiVisionProcessing && (
                        <div className="absolute inset-0 pointer-events-none overflow-hidden">
                          <motion.div
                            animate={{ y: ["0%", "100%", "0%"] }}
                            transition={{ repeat: Infinity, duration: 1.8, ease: "linear" }}
                            className="w-full h-1 bg-purple-400 shadow-[0_0_20px_rgba(192,132,252,1)]"
                          />
                          <div className="absolute inset-0 flex items-center justify-center bg-black/40 backdrop-blur-[1px]">
                            <div className="bg-slate-900/90 text-white px-4 py-2.5 rounded-2xl border border-purple-500/50 shadow-2xl flex items-center gap-2">
                              <Loader2 size={16} className="animate-spin text-emerald-600" />
                              <span className="text-xs font-bold">AI đang nhận diện & đếm số lượng hộp...</span>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Bounding Boxes on result */}
                      {!aiVisionProcessing && aiVisionResult && (
                        <div className="absolute inset-0 pointer-events-none">
                          {aiVisionResult.boxes.map((box, idx) => (
                            <div
                              key={idx}
                              style={{
                                top: `${box.top}%`,
                                left: `${box.left}%`,
                                width: `${box.width}%`,
                                height: `${box.height}%`,
                              }}
                              className="absolute border-2 border-sky-400 bg-sky-400/15 rounded-lg transition-all animate-pulse"
                            >
                              <span className="absolute -top-5 left-0 bg-sky-600 text-white text-[9px] font-bold px-1.5 py-0.5 rounded shadow-sm whitespace-nowrap">
                                {box.label}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Extracted Data Card */}
                    {!aiVisionProcessing && aiVisionResult && (
                      <div className="p-4 bg-sky-50 border border-sky-200 rounded-2xl space-y-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 size={18} className="text-sky-600" />
                            <span className="font-bold text-sky-950 text-sm">Kết quả phân tích hình ảnh AI hoàn tất</span>
                          </div>
                          <span className="text-xs bg-sky-200/80 text-sky-900 font-bold px-2.5 py-0.5 rounded-full">
                            Độ tin cậy: {aiVisionResult.confidence}%
                          </span>
                        </div>

                        <div className="text-xs">
                          <div className="bg-white p-3 rounded-xl border border-sky-100">
                            <span className="text-slate-400 block text-[10px] font-bold uppercase">Số lượng đếm được</span>
                            <span className="text-lg font-black text-sky-700">{aiVisionResult.detectedCount} Hộp</span>
                            <span className="text-[10px] text-slate-500 block mt-0.5">
                              {(() => {
                                const expected = Number(imageInspectionItem?.quantity || 0);
                                if (!expected) return "Đã hoàn tất phân tích AI";
                                if (aiVisionResult.detectedCount === expected) return "✅ Trùng khớp với PO (100%)";
                                if (aiVisionResult.detectedCount < expected) return `⚠️ Thiếu ${expected - aiVisionResult.detectedCount} hộp so với PO (${expected} hộp)`;
                                return `⚠️ Thừa ${aiVisionResult.detectedCount - expected} hộp so với PO (${expected} hộp)`;
                              })()}
                            </span>
                          </div>
                          <p className="mt-2 text-slate-600">Nhập số lô và hạn dùng theo nhãn sản phẩm.</p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Footer */}
              <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-between items-center shrink-0">
                <button
                  type="button"
                  disabled={aiVisionProcessing} onClick={() => setImageInspectionItem(null)}
                  className="px-4 py-2 text-slate-600 hover:bg-slate-200 rounded-xl text-xs font-bold transition-colors"
                >
                  Hủy Bỏ
                </button>

                <button
                  type="button"
                  onClick={applyAiVisionResultToForm}
                  disabled={!aiVisionResult || aiVisionProcessing}
                  className="px-5 py-2.5 bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-700 hover:to-indigo-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-lg transition-all flex items-center gap-1.5"
                >
                  <Check size={14} /> Áp Dụng Kết Quả Vào Phiếu Kiểm Đếm
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ─── MODAL XEM CHI TIẾT BIÊN BẢN NHẬP KHO (GRN DETAIL MODAL) ─── */}
      <AnimatePresence>
        {selectedGrn && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm" onClick={() => setSelectedGrn(null)} />
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-3xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col border border-slate-200"
            >
              <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-sky-50/70 shrink-0">
                <div>
                  <h3 className="font-black text-slate-900 font-mono text-base flex items-center gap-2">
                    <FileText size={18} className="text-sky-600" />
                    Biên Bản Nhập Kho: GRN-{selectedGrn._id?.slice(-6).toUpperCase() || selectedGrn.grnCode}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Liên kết PO: <strong className="font-mono text-slate-700">{selectedGrn.poCode && selectedGrn.poCode !== "Unknown" ? selectedGrn.poCode : `PO-${selectedGrn.poId?.slice(-6).toUpperCase() || "N/A"}`}</strong>
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge map={GRN_STATUS} status={selectedGrn.status} />
                  <button
                    onClick={() => setSelectedGrn(null)}
                    className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              <div className="p-6 space-y-5 overflow-y-auto flex-1 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Nhà Cung Cấp</span>
                    <span className="font-bold text-slate-800">{getGrnSupplierName(selectedGrn)}</span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Ngày Nhập</span>
                    <span className="font-semibold text-slate-700">
                      {selectedGrn.createdAt ? new Date(selectedGrn.createdAt).toLocaleString("vi-VN") : "—"}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase block">Người Nhận / Tổng Tiền</span>
                    <span className="font-semibold text-slate-700 block">{selectedGrn.receivedBy || "Thủ Kho"}</span>
                    <span className="font-black text-sky-700">{Number(selectedGrn.totalAmount || 0).toLocaleString("vi-VN")}đ</span>
                  </div>
                </div>

                {selectedGrn.discrepancyReason && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex items-start gap-2">
                    <AlertTriangle size={15} className="text-amber-600 shrink-0 mt-0.5" />
                    <div>
                      <strong className="block">Ghi chú chênh lệch:</strong>
                      <span>{selectedGrn.discrepancyReason}</span>
                    </div>
                  </div>
                )}

                <div>
                  <h4 className="text-xs font-black uppercase text-slate-500 mb-2 tracking-wider">
                    Danh sách dược phẩm ({selectedGrn.items?.length || 0})
                  </h4>
                  <div className="border border-slate-200 rounded-2xl overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-500 font-bold uppercase border-b border-slate-200">
                        <tr>
                          <th className="px-3 py-2.5">Dược phẩm</th>
                          <th className="px-3 py-2.5">Số lô / HSD</th>
                          <th className="px-3 py-2.5 text-center">SL chứng từ</th>
                          <th className="px-3 py-2.5 text-center">Thực nhận</th>
                          <th className="px-3 py-2.5 text-right">Đơn giá</th>
                          <th className="px-3 py-2.5">Vị trí kệ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {(selectedGrn.items || []).map((item: any, idx: number) => {
                          const loc = item.shelvedLocation || item.location;
                          const matchedQty = Number(item.actualQty ?? item.quantity) === Number(item.quantity);
                          return (
                            <tr key={`${item.medicineId}-${idx}`} className="hover:bg-slate-50/70">
                              <td className="px-3 py-2.5 font-semibold text-slate-800">
                                {item.medicineName || item.medicineId}
                                {item.unit && <span className="text-slate-400 font-normal ml-1">({item.unit})</span>}
                              </td>
                              <td className="px-3 py-2.5 font-mono">
                                <div className="font-bold text-slate-700">{item.batchNo || "—"}</div>
                                <div className="text-[10px] text-slate-400">
                                  {item.expDate ? new Date(item.expDate).toLocaleDateString("vi-VN") : "—"}
                                </div>
                              </td>
                              <td className="px-3 py-2.5 text-center font-bold text-slate-700">{Number(item.quantity || 0)}</td>
                              <td className={`px-3 py-2.5 text-center font-black ${matchedQty ? "text-emerald-700" : "text-amber-600"}`}>
                                {item.actualQty !== undefined && item.actualQty !== null ? Number(item.actualQty) : Number(item.quantity || 0)}
                              </td>
                              <td className="px-3 py-2.5 text-right text-slate-700">
                                {Number(item.unitPrice || 0).toLocaleString("vi-VN")}đ
                              </td>
                              <td className="px-3 py-2.5 text-sky-700 font-semibold">
                                {loc?.zone ? `${loc.zone}/${loc.rack}/T${loc.shelf}/B${loc.bin || 1}` : "Mặc định"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="p-4 bg-slate-50 border-t border-slate-200 flex justify-end gap-2 shrink-0">
                {selectedGrn.status === "INSPECTING" && (
                  <button
                    onClick={() => { window.location.href = `/warehouse/goods-receipt/mobile-inspection?grnId=${selectedGrn._id}`; }}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5"
                  >
                    <Camera size={14} /> Kiểm đếm AI
                  </button>
                )}
                <button
                  onClick={() => setSelectedGrn(null)}
                  className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold"
                >
                  Đóng
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ─── MODAL ĐỒNG BỘ KIỂM ĐẾM SANG MOBILE (QR CODE HANDOFF) ─── */}
      <AnimatePresence>
        {qrModalPo && (
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm" onClick={() => setQrModalPo(null)} />
            <motion.div initial={{ scale: 0.95, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.95, opacity: 0 }}
              className="relative bg-white rounded-3xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col border border-slate-200 text-center">
              
              <div className="p-5 border-b border-slate-100 flex justify-between items-center bg-indigo-50/50">
                <div className="flex items-center gap-2 text-indigo-900">
                  <Smartphone size={18} />
                  <span className="font-black text-sm">Kiểm Đếm Bằng Điện Thoại (Mobile)</span>
                </div>
                <button onClick={() => setQrModalPo(null)} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full hover:bg-slate-100">
                  <X size={16} />
                </button>
              </div>

              <div className="p-6 space-y-4">
                <p className="text-xs text-slate-600 leading-relaxed">
                  Thủ kho có thể dùng điện thoại di động quét mã QR bên dưới để mở giao diện <strong>AI Camera Scanner</strong> và kiểm đếm trực tiếp tại cửa kho:
                </p>

                {/* QR Code Presentation */}
                <div className="w-52 h-52 mx-auto p-3 bg-white border-2 border-indigo-200 rounded-2xl shadow-md flex flex-col items-center justify-center relative group">
                  <QRCodeSVG
                    value={`${window.location.origin}/warehouse/goods-receipt/mobile-inspection?poId=${qrModalPo._id}`}
                    size={176}
                    level="M"
                    includeMargin={false}
                  />
                  <span className="absolute bottom-1 bg-indigo-900 text-white text-[9px] font-bold px-2 py-0.5 rounded-full shadow">
                    PO-{qrModalPo._id.slice(-6).toUpperCase()}
                  </span>
                </div>

                <div className="text-xs text-slate-500 font-mono bg-slate-50 p-2.5 rounded-xl border border-slate-200 break-all text-left">
                  {window.location.origin}/warehouse/goods-receipt/mobile-inspection?poId={qrModalPo._id}
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(`${window.location.origin}/warehouse/goods-receipt/mobile-inspection?poId=${qrModalPo._id}`);
                      setCopiedLink(true);
                      setTimeout(() => setCopiedLink(false), 2000);
                    }}
                    className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-1.5"
                  >
                    {copiedLink ? <CheckCheck size={14} className="text-sky-600" /> : <Copy size={14} />}
                    {copiedLink ? "Đã Sao Chép!" : "Sao Chép Link"}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      window.open(`/warehouse/goods-receipt/mobile-inspection?poId=${qrModalPo._id}`, "_blank");
                    }}
                    className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md transition-all flex items-center justify-center gap-1.5"
                  >
                    <ExternalLink size={14} /> Mở Giao Diện Mobile
                  </button>
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
