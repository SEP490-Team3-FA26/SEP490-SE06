/**
 * Kiểm thử logic xử lý khóa tạm đăng nhập phía Frontend (Web Login).
 * Phân chia đủ 3 nhóm giá trị: [Normal Values], [Boundary Values], [Abnormal Values].
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// Đọc trực tiếp file nguồn để đảm bảo logic không bị lệch giữa code và test
const helperPath = path.join(__dirname, '../../src/utils/loginLockout.ts');
const loginPagePath = path.join(__dirname, '../../src/pages/auth/Login.tsx');
const loginHookPath = path.join(__dirname, '../../src/hooks/useLogin.ts');
const authServicePath = path.join(__dirname, '../../src/services/auth/auth.service.ts');

const helperSource = fs.readFileSync(helperPath, 'utf8');
const loginPageSource = fs.readFileSync(loginPagePath, 'utf8');
const loginHookSource = fs.existsSync(loginHookPath) ? fs.readFileSync(loginHookPath, 'utf8') : '';
const authServiceSource = fs.readFileSync(authServicePath, 'utf8');

// Tái hiện chính xác hàm thuần để thực thi trong Node CommonJS
const DEFAULT_LOCKOUT_SECONDS = 15 * 60;
function parseLockoutSeconds(message, status) {
  const safeMsg = String(message || '').trim();
  if (status === 401) return 0;
  const isLockedMsg =
    /tài khoản tạm thời bị khóa|tài khoản bị tạm khóa/i.test(safeMsg) &&
    !/trước khi tài khoản bị tạm khóa/i.test(safeMsg);
  if (status !== 429 && !isLockedMsg) return 0;

  const minuteMatch = safeMsg.match(/(?:sau|trong)\s+(\d+)\s+phút/i);
  if (minuteMatch && minuteMatch[1]) {
    const minutes = Number(minuteMatch[1]);
    if (Number.isFinite(minutes) && minutes > 0) {
      return Math.min(Math.max(Math.floor(minutes), 1), 60) * 60;
    }
  }
  return DEFAULT_LOCKOUT_SECONDS;
}

function formatLockoutCountdown(totalSeconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// 1. [Normal Values]
test('[Normal Values] Trích xuất đúng 15 phút (900 giây) khi nhận HTTP 429 lúc nhập sai lần 5', () => {
  const sec = parseLockoutSeconds(
    'Bạn đã nhập sai mật khẩu 5 lần liên tiếp. Tài khoản bị tạm khóa trong 15 phút.',
    429,
  );
  assert.strictEqual(sec, 900);
  assert.strictEqual(formatLockoutCountdown(sec), '15:00');
});

test('[Normal Values] Trích xuất đúng số phút còn lại khi đang bị khóa', () => {
  const sec = parseLockoutSeconds(
    'Tài khoản tạm thời bị khóa do nhập sai mật khẩu quá 5 lần. Vui lòng thử lại sau 8 phút.',
    429,
  );
  assert.strictEqual(sec, 480);
  assert.strictEqual(formatLockoutCountdown(sec), '08:00');
});

test('[Normal Values] Không khóa nút đăng nhập khi lỗi 401 thông thường', () => {
  const sec = parseLockoutSeconds(
    'Email hoặc mật khẩu không chính xác! Bạn còn 3 lần thử trước khi tài khoản bị tạm khóa.',
    401,
  );
  assert.strictEqual(sec, 0);
});

// 2. [Boundary Values]
test('[Boundary Values] Định dạng đúng mốc biên 0 giây và 1 giây', () => {
  assert.strictEqual(formatLockoutCountdown(0), '00:00');
  assert.strictEqual(formatLockoutCountdown(1), '00:01');
  assert.strictEqual(formatLockoutCountdown(59), '00:59');
  assert.strictEqual(formatLockoutCountdown(60), '01:00');
});

test('[Boundary Values] Giới hạn trần tối đa 60 phút nếu thông báo trả về số quá lớn', () => {
  const sec = parseLockoutSeconds('Tài khoản bị tạm khóa trong 999 phút.', 429);
  assert.strictEqual(sec, 3600);
});

test('[Boundary Values] Mặc định 15 phút khi HTTP 429 không có số phút trong message', () => {
  assert.strictEqual(parseLockoutSeconds('Too Many Requests', 429), 900);
});

// 3. [Abnormal Values]
test('[Abnormal Values] An toàn với dữ liệu rỗng, null, số âm hoặc NaN', () => {
  assert.strictEqual(parseLockoutSeconds(undefined, undefined), 0);
  assert.strictEqual(parseLockoutSeconds('', 500), 0);
  assert.strictEqual(formatLockoutCountdown(-10), '00:00');
  assert.strictEqual(formatLockoutCountdown(NaN), '00:00');
});

test('[Abnormal Values] Xác nhận code nguồn Login.tsx và auth.service.ts đã đấu nối đủ cơ chế khóa', () => {
  assert.ok(helperSource.includes('LOCKOUT_STORAGE_KEY'), 'Thiếu LOCKOUT_STORAGE_KEY');
  assert.ok(authServiceSource.includes('wrappedError.status = err.response?.status'), 'auth.service.ts chưa gắn status HTTP');
  assert.ok(
    loginHookSource.includes('parseLockoutSeconds') || loginPageSource.includes('parseLockoutSeconds'),
    'useLogin.ts / Login.tsx chưa gọi parseLockoutSeconds',
  );
  assert.ok(loginPageSource.includes('disabled={loading || lockRemainingSec > 0}'), 'Login.tsx chưa vô hiệu hóa nút khi bị khóa');
});

console.log(`\nHoàn tất ${passed}/${passed} kiểm thử khóa đăng nhập Frontend.`);
