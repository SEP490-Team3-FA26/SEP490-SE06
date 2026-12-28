const assert = require('assert');
const fs = require('fs');
const path = require('path');

const frontendRoot = path.resolve(__dirname, '../..');
const readSrc = (relPath) => fs.readFileSync(path.join(frontendRoot, relPath), 'utf8');

const hookSrc = readSrc('src/hooks/useRealtimeTranslation.ts');
const serviceSrc = readSrc('src/services/ai/translation.service.ts');
const modalSrc = readSrc('src/pages/pharmacist/components/QuickTranslateModal.tsx');
const livePageSrc = readSrc('src/pages/pharmacist/LiveTranslatorPage.tsx');
const retailViewSrc = readSrc('src/pages/pharmacist/components/RetailView.tsx');
const auditModalSrc = readSrc('src/pages/pharmacist/components/AIPharmacistAuditModal.tsx');
const appSrc = readSrc('src/App.tsx');

console.log('🧪 BẮT ĐẦU CHẠY KIỂM THỬ FRONTEND PHIÊN DỊCH EN <-> VI & BIÊN BẢN A4...\n');

// =========================================================================
// NHÓM 1: [Normal Values] - Luồng nghiệp vụ & giao diện chuẩn
// =========================================================================
console.log('--- 1. [Normal Values] Luồng nghiệp vụ & giao diện chuẩn ---');

// Test 1.1: Đăng ký route /pharmacist/live-translator trong App.tsx
assert.ok(
  appSrc.includes('path="live-translator"') && appSrc.includes('<LiveTranslatorPage />'),
  'Test 1.1 Thất bại: Thiếu route live-translator trong App.tsx',
);
console.log('  ✅ Test 1.1: Route /pharmacist/live-translator đã được đăng ký đúng');

// Test 1.2: QuickTranslateModal truyền open vào useRealtimeTranslation(open) để chỉ mở Socket.IO khi dùng
assert.ok(
  modalSrc.includes('useRealtimeTranslation(open)'),
  'Test 1.2 Thất bại: QuickTranslateModal phải truyền open vào useRealtimeTranslation(open)',
);
console.log('  ✅ Test 1.2: QuickTranslateModal chỉ mở Socket.IO khi modal thực sự mở');

// Test 1.3: useRealtimeTranslation fallback đúng cổng API Gateway localhost:4000
assert.ok(
  hookSrc.includes('http://localhost:4000') && !hookSrc.includes('http://localhost:3000'),
  'Test 1.3 Thất bại: Fallback URL của Socket.IO phải là http://localhost:4000',
);
console.log('  ✅ Test 1.3: Socket.IO trỏ đúng cổng API Gateway (localhost:4000)');

// Test 1.4: Chỉ hỗ trợ cặp ngôn ngữ EN <-> VI ở UI & hook
assert.ok(modalSrc.includes('EN ↔ VI'), 'Test 1.4a Thất bại: QuickTranslateModal phải hiển thị badge EN ↔ VI');
assert.ok(
  livePageSrc.includes('English (EN) ↔ Tiếng Việt (VI)'),
  'Test 1.4b Thất bại: LiveTranslatorPage phải hiển thị English (EN) ↔ Tiếng Việt (VI)',
);
assert.ok(
  hookSrc.includes("useState<string>('en')"),
  'Test 1.4c Thất bại: Ngôn ngữ mặc định của khách phải là en',
);
console.log('  ✅ Test 1.4: Giao diện và hook cố định cặp ngôn ngữ EN ↔ VI');

// Test 1.5: Màn hình dịch không tự kê đơn / không hiển thị danh sách thuốc gợi ý bên trong bong bóng dịch
assert.ok(
  !modalSrc.includes('Còn sẵn tại kho chi nhánh'),
  'Test 1.5a Thất bại: QuickTranslateModal không được tự hiển thị gợi ý thuốc',
);
assert.ok(
  !livePageSrc.includes('Thuốc còn sẵn tại kho chi nhánh'),
  'Test 1.5b Thất bại: LiveTranslatorPage không được tự hiển thị gợi ý thuốc',
);
console.log('  ✅ Test 1.5: Màn hình dịch chỉ làm nhiệm vụ dịch hai chiều, không kê đơn bừa bãi');

// Test 1.6: Nút "Đưa triệu chứng sang AI tư vấn thuốc" gọi thẳng handleSendVoiceToAI(symptomTextVi)
assert.ok(
  modalSrc.includes('Đưa triệu chứng sang AI tư vấn thuốc'),
  'Test 1.6a Thất bại: Thiếu nút chuyển triệu chứng sang AI tư vấn thuốc',
);
assert.ok(
  retailViewSrc.includes('handleSendVoiceToAI(symptomTextVi)'),
  'Test 1.6b Thất bại: RetailView chưa tự gọi thẳng handleSendVoiceToAI(symptomTextVi)',
);
console.log('  ✅ Test 1.6: Chuyển triệu chứng từ modal dịch chạy thẳng qua gợi ý thuốc POS');

// Test 1.7: LiveTranslatorPage có nút Xoay 180° (Phương án A - Split-View tại quầy)
assert.ok(
  livePageSrc.includes('Xoay 180°') && livePageSrc.includes('rotate-180'),
  'Test 1.7 Thất bại: Thiếu chế độ Xoay 180° trên LiveTranslatorPage',
);
console.log('  ✅ Test 1.7: LiveTranslatorPage hỗ trợ đầy đủ nút Xoay 180° tại quầy');

// Test 1.8: AIPharmacistAuditModal & Banner RetailView sử dụng layout A4 cơ bản
assert.ok(
  auditModalSrc.includes('max-w-[794px]') && auditModalSrc.includes('print:hidden'),
  'Test 1.8a Thất bại: AIPharmacistAuditModal chưa theo chuẩn khung in A4',
);
assert.ok(
  !retailViewSrc.includes('ĐÃ XÁC NHẬN BƯỚC CUỐI • CHUẨN GPP') &&
    retailViewSrc.includes('Đã xác nhận thẩm định đơn thuốc (Chuẩn GPP)'),
  'Test 1.8b Thất bại: Banner xác nhận thẩm định trong RetailView chưa được chuyển sang style cơ bản',
);
console.log('  ✅ Test 1.8: Biên bản thẩm định & banner RetailView chuẩn style tờ giấy A4 cơ bản');

// =========================================================================
// NHÓM 2: [Boundary Values] - Ranh giới & chống trùng lặp
// =========================================================================
console.log('\n--- 2. [Boundary Values] Kiểm tra giá trị biên ---');

// Test 2.1: Bảo vệ không gửi file ghi âm rỗng/quá ngắn (< 600 bytes)
assert.ok(
  hookSrc.includes('blob.size < 600'),
  'Test 2.1 Thất bại: Thiếu kiểm tra ngưỡng ghi âm tối thiểu 600 bytes',
);
console.log('  ✅ Test 2.1: Chặn gửi đoạn ghi âm quá ngắn (< 600 bytes)');

// Test 2.2: Chống trùng lặp tin nhắn realtime khi vừa nhận HTTP vừa nhận Socket.IO
assert.ok(
  hookSrc.includes('prev.some((m) => m._id === payload.message._id)') &&
    hookSrc.includes('prev.some((m) => m._id === msg._id)'),
  'Test 2.2 Thất bại: Thiếu dedupe tin nhắn theo _id',
);
console.log('  ✅ Test 2.2: Dedupe tin nhắn theo _id tránh nhân đôi bong bóng hội thoại');

// Test 2.3: getBcp47ByLang xử lý an toàn mã ngôn ngữ fallback
assert.ok(
  hookSrc.includes("return code === 'vi' ? 'vi-VN' : 'en-US'"),
  'Test 2.3 Thất bại: Thiếu fallback BCP-47 an toàn về en-US/vi-VN',
);
console.log('  ✅ Test 2.3: Fallback BCP-47 an toàn cho SpeechSynthesis TTS');

// Test 2.4: RetailView dùng onClick={() => handleSendVoiceToAI()} để không lọt MouseEvent
assert.ok(
  retailViewSrc.includes('onClick={() => handleSendVoiceToAI()}'),
  'Test 2.4 Thất bại: onClick phải bọc arrow function để tránh truyền nhầm MouseEvent',
);
console.log('  ✅ Test 2.4: Bọc arrow function an toàn cho handleSendVoiceToAI');

// =========================================================================
// NHÓM 3: [Abnormal Values] - Dữ liệu dị thường & tuân thủ chính sách
// =========================================================================
console.log('\n--- 3. [Abnormal Values] Kiểm tra bảo mật & chính sách ---');

// Test 3.1: Đảm bảo cả 2 useEffect (fetch languages & Socket.IO) đều guard if (!enabled) return;
const enabledGuardMatches = hookSrc.match(/if \(!enabled\) return;/g) || [];
assert.ok(
  enabledGuardMatches.length >= 2,
  `Test 3.1 Thất bại: Phải có ít nhất 2 guard 'if (!enabled) return;' (hiện có ${enabledGuardMatches.length})`,
);
console.log('  ✅ Test 3.1: Cả effect nạp ngôn ngữ và Socket.IO đều bị khóa khi enabled=false');

// Test 3.2: Không còn danh sách ngôn ngữ ngoài EN/VI trong DEFAULT_LANGUAGES
for (const removedCode of ['ko-KR', 'ja-JP', 'zh-CN', 'fr-FR', 'ru-RU', 'th-TH', 'de-DE', 'es-ES']) {
  assert.ok(
    !hookSrc.includes(removedCode),
    `Test 3.2 Thất bại: Vẫn còn sót ngôn ngữ ${removedCode} trong useRealtimeTranslation.ts`,
  );
}
console.log('  ✅ Test 3.2: Đã loại bỏ hoàn toàn các ngôn ngữ ngoài EN ↔ VI');

// Test 3.3: Chính sách Zero Mock Data trong translation.service.ts
assert.ok(
  !serviceSrc.toLowerCase().includes('mock') && !serviceSrc.toLowerCase().includes('fallback data'),
  'Test 3.3 Thất bại: translation.service.ts không được chứa mock data',
);
console.log('  ✅ Test 3.3: translation.service.ts tuân thủ Zero Mock Data');

// Test 3.4: Không sử dụng Google/OS/Browser Notification API
for (const [name, src] of [
  ['useRealtimeTranslation.ts', hookSrc],
  ['QuickTranslateModal.tsx', modalSrc],
  ['LiveTranslatorPage.tsx', livePageSrc],
]) {
  assert.ok(
    !src.includes('Notification.requestPermission') && !src.includes('new Notification('),
    `Test 3.4 Thất bại: ${name} không được dùng OS/Browser Notification API`,
  );
}
console.log('  ✅ Test 3.4: Không sử dụng thông báo OS / Google / trình duyệt');

// Test 3.5: Không còn hiệu ứng animate-ping / gradient lòe loẹt trên AIPharmacistAuditModal
assert.ok(
  !auditModalSrc.includes('animate-ping') && !auditModalSrc.includes('bg-gradient-to-'),
  'Test 3.5 Thất bại: AIPharmacistAuditModal phải giữ kiểu giấy A4 tối giản',
);
console.log('  ✅ Test 3.5: AIPharmacistAuditModal sạch hiệu ứng thừa, đúng chuẩn A4');

console.log('\n🎉 TẤT CẢ 17 TEST CASE FRONTEND PHIÊN DỊCH & BIÊN BẢN A4 ĐỀU PASS 100%!');
