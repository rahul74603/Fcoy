// ═══════════════════════════════════════════════════════════════════════
// SUBSCRIPTION PAYMENTS — OWNER-CONFIRMS FLOW (pure helpers, no I/O)
//
// Why this file exists: payment verification for Fcoy subscriptions is
// OWNER-CONFIRMS (Sunil's call, 2026-11-29 — no Razorpay, no gateway, no
// KYC, ₹0 fees). The company pays by UPI / bank transfer OUTSIDE the app
// and submits the UTR; the owner checks the bank/UPI app and confirms in
// the owner console. Only the confirm step activates anything.
//
// Flow:
//   1. CC (or developer) calls manageSubscription action `submitPayment`
//      → a `subscriptionPayments/{id}` record is created with
//      status 'pending'. Nothing is activated.
//   2. Developer ONLY calls `confirmPayment` (or `rejectPayment`).
//      Confirm re-reads the plan from the catalog (price/duration are
//      never trusted from the claim), activates/renews server-side, and
//      marks the record 'approved' with confirmedBy/confirmedAt.
//   3. The old `activate` / `extend` actions are now developer-only
//      (except `activate` inside the first-run window, where the setup
//      wizard runs) so a CC can no longer self-activate by claiming a
//      paymentRef.
//
// The helpers here are pure (no Firestore, no Admin SDK) so they can be
// unit-tested in plain Node — see test/subscriptionPayments.test.mjs.
// The callable in index.js owns all Firestore access and converts
// PaymentError into an HttpsError.
// ═══════════════════════════════════════════════════════════════════════

export class PaymentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentError';
  }
}

/** Payment modes the app accepts — single source of truth (index.js imports this). */
export const SUBSCRIPTION_PAYMENT_MODES = ['Cash', 'UPI', 'Bank Transfer', 'PO', 'Cheque', 'Other'];

/**
 * Validate + normalize a payment claim (UTR / reference).
 * Throws PaymentError on anything invalid — the caller converts it to an
 * HttpsError('invalid-argument', ...).
 */
export function validatePaymentClaim({ paymentMode, paymentRef, remarks }) {
  const mode = String(paymentMode ?? '').trim();
  if (!SUBSCRIPTION_PAYMENT_MODES.includes(mode)) {
    throw new PaymentError(`paymentMode "${mode}" allowed nahi hai.`);
  }
  const ref = String(paymentRef ?? '').trim();
  // UTR / txn id / PO number: 4–64 chars, no spaces (UTRs are digits,
  // PO numbers look like PO/2026/1234). Anything shorter is not a real ref.
  if (ref.length < 4 || ref.length > 64 || !/^[A-Za-z0-9\-_/.]+$/.test(ref)) {
    throw new PaymentError('Payment reference (UTR / txn id) sahi nahi hai — 4–64 characters, bina space.');
  }
  const note = String(remarks ?? '').trim().slice(0, 200);
  return { paymentMode: mode, paymentRef: ref, remarks: note };
}

function addMonths(date, months) {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

/**
 * Compute the activation window for a plan — the SAME rule `activate`
 * always used, shared by `confirmPayment` so a confirmed payment and a
 * direct activation can never disagree:
 *   • fresh: starts now, history 'ACTIVATED'
 *   • renew (continueFromCurrentEnd && a current endDate exists): starts
 *     at the old endDate when it is still in the future (bache hue din
 *     waste nahi), history 'RENEWED' — even when the old period already
 *     ended, the action is still 'RENEWED' (matches legacy behaviour).
 */
export function computeActivationWindow({ durationMonths, currentEndDate, now, continueFromCurrentEnd }) {
  const start0 = now instanceof Date ? now : new Date(now);
  let start = start0;
  let historyAction = 'ACTIVATED';
  if (continueFromCurrentEnd && currentEndDate) {
    const prevEnd = new Date(currentEndDate);
    if (!Number.isNaN(prevEnd.getTime()) && prevEnd > start0) start = prevEnd;
    historyAction = 'RENEWED';
  }
  const end = addMonths(start, durationMonths);
  return { start, end, historyAction };
}

/**
 * A payment record may only move out of 'pending' once. Throws
 * PaymentError when the record is missing or already decided — so a
 * double-confirm can never activate twice.
 */
export function assertPaymentApprovable(payment, paymentId) {
  if (!payment) throw new PaymentError(`Payment "${paymentId}" nahi mila.`);
  if (payment.status !== 'pending') {
    throw new PaymentError(`Ye payment pehle hi ${payment.status} hai — dobara confirm/reject nahi ho sakta.`);
  }
}
