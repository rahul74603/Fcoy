// ═══════════════════════════════════════════════════════════════════════
// Unit tests for the owner-confirms payment flow (pure helpers).
// Pure Node — no emulator, no Admin SDK. Run: node test/subscriptionPayments.test.mjs
// ═══════════════════════════════════════════════════════════════════════

import assert from 'node:assert/strict';
import {
  SUBSCRIPTION_PAYMENT_MODES, validatePaymentClaim,
  computeActivationWindow, assertPaymentApprovable, PaymentError,
} from '../subscriptionPayments.mjs';

let passed = 0;
const tests = [];
const t = (name, fn) => tests.push({ name, fn });

async function main() {
  for (const { name, fn } of tests) {
    await fn();
    passed += 1;
    console.log(`✓ ${name}`);
  }
  console.log(`\nSUBSCRIPTION PAYMENTS UNIT TESTS: ${passed} passed, 0 failed`);
}

const throwsPaymentError = (fn, match) => {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof PaymentError, `expected PaymentError, got ${err?.name}: ${err?.message}`);
    if (match) assert.match(err.message, match);
    return true;
  });
};

// ── payment modes ──
t('payment modes include UPI, Cash and Bank Transfer', () => {
  for (const m of ['UPI', 'Cash', 'Bank Transfer', 'PO', 'Cheque', 'Other']) {
    assert.ok(SUBSCRIPTION_PAYMENT_MODES.includes(m), `missing mode ${m}`);
  }
});

// ── validatePaymentClaim ──
t('valid UPI claim passes through, trimmed', () => {
  const out = validatePaymentClaim({ paymentMode: 'UPI', paymentRef: '  456789012345  ', remarks: '  paid  ' });
  assert.equal(out.paymentMode, 'UPI');
  assert.equal(out.paymentRef, '456789012345');
  assert.equal(out.remarks, 'paid');
});

t('PO reference with slashes is accepted', () => {
  const out = validatePaymentClaim({ paymentMode: 'PO', paymentRef: 'PO/2026/1234', remarks: '' });
  assert.equal(out.paymentRef, 'PO/2026/1234');
});

t('unknown payment mode is rejected', () => {
  throwsPaymentError(
    () => validatePaymentClaim({ paymentMode: 'Bitcoin', paymentRef: '456789012345', remarks: '' }),
    /allowed nahi hai/,
  );
});

t('empty payment ref is rejected', () => {
  throwsPaymentError(
    () => validatePaymentClaim({ paymentMode: 'UPI', paymentRef: '   ', remarks: '' }),
    /Payment reference/,
  );
});

t('too-short ref (not a real UTR) is rejected', () => {
  throwsPaymentError(
    () => validatePaymentClaim({ paymentMode: 'UPI', paymentRef: '123', remarks: '' }),
    /Payment reference/,
  );
});

t('ref with a space is rejected', () => {
  throwsPaymentError(
    () => validatePaymentClaim({ paymentMode: 'UPI', paymentRef: '4567 89012345', remarks: '' }),
    /Payment reference/,
  );
});

t('over-long ref is rejected', () => {
  throwsPaymentError(
    () => validatePaymentClaim({ paymentMode: 'UPI', paymentRef: '1'.repeat(65), remarks: '' }),
    /Payment reference/,
  );
});

t('remarks are capped at 200 chars', () => {
  const out = validatePaymentClaim({ paymentMode: 'Cash', paymentRef: 'CASH-08AUG', remarks: 'x'.repeat(500) });
  assert.equal(out.remarks.length, 200);
});

// ── computeActivationWindow ──
const now = new Date('2026-11-29T10:00:00.000Z');

t('fresh activation starts now, ends +duration, ACTIVATED', () => {
  const win = computeActivationWindow({
    durationMonths: 1, currentEndDate: '', now, continueFromCurrentEnd: false,
  });
  assert.equal(win.historyAction, 'ACTIVATED');
  assert.equal(win.start.toISOString(), now.toISOString());
  assert.equal(win.end.toISOString(), '2026-12-29T10:00:00.000Z');
});

t('renew with a future endDate continues from it, RENEWED', () => {
  const win = computeActivationWindow({
    durationMonths: 3, currentEndDate: '2026-12-15T10:00:00.000Z', now, continueFromCurrentEnd: true,
  });
  assert.equal(win.historyAction, 'RENEWED');
  assert.equal(win.start.toISOString(), '2026-12-15T10:00:00.000Z');
  assert.equal(win.end.toISOString(), '2027-03-15T10:00:00.000Z');
});

t('renew with a past endDate starts now but is still RENEWED', () => {
  const win = computeActivationWindow({
    durationMonths: 1, currentEndDate: '2026-11-01T10:00:00.000Z', now, continueFromCurrentEnd: true,
  });
  assert.equal(win.historyAction, 'RENEWED');
  assert.equal(win.start.toISOString(), now.toISOString());
  assert.equal(win.end.toISOString(), '2026-12-29T10:00:00.000Z');
});

t('continue flag without a current endDate is a fresh ACTIVATED', () => {
  const win = computeActivationWindow({
    durationMonths: 12, currentEndDate: '', now, continueFromCurrentEnd: true,
  });
  assert.equal(win.historyAction, 'ACTIVATED');
  assert.equal(win.end.toISOString(), '2027-11-29T10:00:00.000Z');
});

t('garbage current endDate does not crash the window', () => {
  const win = computeActivationWindow({
    durationMonths: 1, currentEndDate: 'not-a-date', now, continueFromCurrentEnd: true,
  });
  assert.equal(win.historyAction, 'RENEWED');
  assert.equal(win.start.toISOString(), now.toISOString());
});

// ── assertPaymentApprovable ──
t('pending payment is approvable', () => {
  assertPaymentApprovable({ status: 'pending' }, 'pay1');
});

t('already-approved payment cannot be approved again', () => {
  throwsPaymentError(
    () => assertPaymentApprovable({ status: 'approved' }, 'pay1'),
    /pehle hi approved hai/,
  );
});

t('rejected payment cannot be approved again', () => {
  throwsPaymentError(
    () => assertPaymentApprovable({ status: 'rejected' }, 'pay1'),
    /pehle hi rejected hai/,
  );
});

t('missing payment record is rejected', () => {
  throwsPaymentError(() => assertPaymentApprovable(null, 'pay1'), /nahi mila/);
});

await main();
