const assert = require('assert');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const esbuild = require('esbuild');

// Biên dịch trực tiếp feedback.ts sang CJS trong bộ nhớ để kiểm thử mã nguồn thật
function loadFeedbackModule() {
  const filePath = path.resolve(__dirname, '../../src/utils/feedback.ts');
  const source = fs.readFileSync(filePath, 'utf8');
  const transformed = esbuild.transformSync(source, {
    loader: 'ts',
    format: 'cjs',
    target: 'es2020',
  });
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    Map,
    Set,
    Promise,
  };
  vm.runInNewContext(transformed.code, sandbox, { filename: 'feedback.ts' });
  return mod.exports;
}

async function runTests() {
  console.log('====================================================================');
  console.log('BAT DAU KIEM THU UNIT TEST: APP FEEDBACK (TOAST & DIALOG QUEUE)');
  console.log('====================================================================');

  const {
    appToast,
    appDialog,
    subscribeFeedback,
    dismissToast,
    resolveCurrentDialog,
  } = loadFeedbackModule();

  let latestState = { toasts: [], dialogs: [] };
  const unsubscribe = subscribeFeedback((next) => {
    latestState = next;
  });

  // --- 1. [Normal Values] ---
  console.log('\n--- 1. [Normal Values] Luong nghiep vu chuan ---');
  const t1 = appToast.success('Thanh toan thanh cong', undefined, 0);
  assert.strictEqual(latestState.toasts.length, 1);
  assert.strictEqual(latestState.toasts[0].tone, 'success');
  assert.strictEqual(latestState.toasts[0].title, 'Thành công');
  dismissToast(t1);
  assert.strictEqual(latestState.toasts.length, 0);
  console.log('PASS [Normal] appToast.success va dismissToast hoat dong dung.');

  const pConfirm = appDialog.confirm({
    title: 'Xac nhan',
    message: 'Ban co chac chan?',
    tone: 'warning',
  });
  assert.strictEqual(latestState.dialogs.length, 1);
  const dConfirmId = latestState.dialogs[0].id;
  resolveCurrentDialog(true, dConfirmId);
  const confirmResult = await pConfirm;
  assert.strictEqual(confirmResult, true);
  assert.strictEqual(latestState.dialogs.length, 0);
  console.log('PASS [Normal] appDialog.confirm resolve true dung khi xac nhan.');

  // --- 2. [Boundary Values] ---
  console.log('\n--- 2. [Boundary Values] Hang doi nhieu dialog va duration = 0 ---');
  const p1 = appDialog.confirm('Dialog 1');
  const p2 = appDialog.confirm('Dialog 2');
  assert.strictEqual(latestState.dialogs.length, 2);
  const id1 = latestState.dialogs[0].id;
  const id2 = latestState.dialogs[1].id;
  assert.notStrictEqual(id1, id2);

  // --- 3. [Abnormal Values] ---
  console.log('\n--- 3. [Abnormal Values] Chong bam dup dialogId va goi tren queue rong ---');
  resolveCurrentDialog(true, id1);
  // Goi lai voi id1 lan thu 2 (mo phong bam dup nut Xac nhan) -> phai bi bo qua, khong resolve d2
  resolveCurrentDialog(true, id1);
  assert.strictEqual(latestState.dialogs.length, 1);
  assert.strictEqual(latestState.dialogs[0].id, id2);
  assert.strictEqual(await p1, true);

  resolveCurrentDialog(false, id2);
  assert.strictEqual(await p2, false);
  assert.strictEqual(latestState.dialogs.length, 0);

  // Goi tren queue rong / id khong ton tai khong duoc throw
  assert.doesNotThrow(() => resolveCurrentDialog(false, 'non_existent_id'));
  assert.doesNotThrow(() => dismissToast('non_existent_toast'));
  console.log('PASS [Abnormal] Chong bam dup dialogId va xu ly id khong ton tai an toan.');

  unsubscribe();
  console.log('\nTAT CA BAI TEST FEEDBACK DIALOG DEU PASS 100%!');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
