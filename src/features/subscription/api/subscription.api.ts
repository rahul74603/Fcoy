// src/features/subscription/api/subscription.api.ts
//
// SUBSCRIPTION — CLIENT API (post C1 fix)
//
// Enforcement moved SERVER-SIDE (Cloud Function `manageSubscription` in
// functions/index.js). The client NEVER writes `subscription/current`
// directly any more — Firestore rules deny direct client writes to that
// document entirely (Admin SDK bypasses rules, so only the function can
// write it). The client only:
//   • reads the server-written status (`fetchCurrentSubscription`),
//   • asks the function to activate / extend / cancel / renew,
//   • reads/writes the plan CATALOG (`subscriptionPlans`, CC-only in rules).
//
// The function validates, server-side: caller is an active CC/developer,
// the plan exists in the catalog, amount == catalog price (never the
// client's number), dates are computed server-side from the plan duration.
// A client can no longer self-issue a free/forever plan.
//
// ⚠️ REMAINING (needs a Sunil / payment decision, NOT fixed here):
// payment verification. There is still NO payment provider — the function
// records the paymentMode/paymentRef the caller claims, it does NOT verify
// that any money arrived. Until a provider (UPI gateway / Razorpay /
// manual-owner-confirm) is chosen, a CC can still activate a plan by
// claiming a payment. The server-side move closes the *arbitrary*
// endDate/amount hole; it does not prove payment.
//
// UPDATE 2026-11-29 — OWNER-CONFIRMS (Sunil's call: no Razorpay, no
// gateway): the claim-then-activate hole is closed. `activate` / `extend`
// are now developer-only (except `activate` in the first-run window, where
// the setup wizard runs). A CC submits a payment claim via
// `submitPayment` (UTR + plan + mode → `subscriptionPayments/{id}` with
// status 'pending'); ONLY the developer confirms it (`confirmPayment`,
// which activates server-side from the catalog) or rejects it
// (`rejectPayment`). A claimed UTR alone activates nothing any more.

import {
  collection, doc, getDocs, getDoc, setDoc, addDoc,
  query, orderBy, limit, deleteField,
} from 'firebase/firestore';
import { getFunctions, httpsCallable, connectFunctionsEmulator } from 'firebase/functions';
import { db, app } from '../../../config/firebase';
import {
  SubscriptionPlan, UnitSubscription, SubscriptionHistoryEntry,
  SubscriptionPayment, SubscriptionPaymentStatus,
  HistoryAction, DEFAULT_PLANS,
} from '../types/subscription.types';

// ─────────────────────────────────────────────
// COLLECTION PATHS
// ─────────────────────────────────────────────
const PLANS_COL = 'subscriptionPlans';       // subscriptionPlans/{planId}
const CURRENT_DOC = 'subscription/current';  // subscription/current (server-written only)
const HISTORY_COL = 'subscriptionHistory';   // subscriptionHistory/{autoId}
const PAYMENTS_COL = 'subscriptionPayments'; // subscriptionPayments/{autoId} (server-written only)

// ─────────────────────────────────────────────
// SERVER CALLABLE — manageSubscription
// ─────────────────────────────────────────────
let cachedFunctions: ReturnType<typeof getFunctions> | null = null;
function functionsInstance() {
  if (cachedFunctions) return cachedFunctions;
  const region = (import.meta.env.VITE_FUNCTIONS_REGION as string | undefined) || 'us-central1';
  cachedFunctions = getFunctions(app, region);
  if (import.meta.env.VITE_USE_FUNCTIONS_EMULATOR === 'true') {
    connectFunctionsEmulator(cachedFunctions, 'localhost', 5001);
  }
  return cachedFunctions;
}

export type ManageSubscriptionAction =
  | 'activate' | 'extend' | 'cancel' | 'renewWithOwnerKey' | 'setOwnerKey'
  | 'initPending' | 'syncFromMaster'
  | 'submitPayment' | 'confirmPayment' | 'rejectPayment';

export interface ManageSubscriptionRequest {
  action: ManageSubscriptionAction;
  planId?: string;
  months?: number;
  paymentMode?: string;
  paymentRef?: string;
  remarks?: string;
  continueFromCurrentEnd?: boolean;
  startDate?: string;
  ownerKey?: string;
  ownerKeyHash?: string;
  ownerKeySalt?: string;
  ownerKeyAlgo?: string;
  ownerKeyIterations?: number;
  paymentId?: string;
  reason?: string;
}

export interface ManageSubscriptionResult {
  subscription: UnitSubscription | null;
  endDate?: string;
  payment?: SubscriptionPayment;
}

/** Call the server-side subscription function. Throws a readable Error. */
export async function callManageSubscription(
  req: ManageSubscriptionRequest,
): Promise<ManageSubscriptionResult> {
  const callable = httpsCallable<ManageSubscriptionRequest, ManageSubscriptionResult>(
    functionsInstance(), 'manageSubscription');
  try {
    const res = await callable(req);
    return res.data;
  } catch (e: unknown) {
    const err = e as { code?: string; message?: string };
    if (err.code === 'permission-denied' || err.code === 'unauthenticated') {
      throw new Error('SURAKSHA: subscription sirf active Company Commander / Developer badal sakta hai.');
    }
    if (err.code === 'invalid-argument') {
      throw new Error(err.message ?? 'Subscription request galat hai (plan / months check karo).');
    }
    if (err.code === 'failed-precondition' || err.code === 'unavailable') {
      throw new Error('Server abhi reachable nahi. Cloud Functions deploy/emulator check karo.');
    }
    throw new Error(err.message ?? 'Subscription update nahi ho paya.');
  }
}

// ─────────────────────────────────────────────
// PLANS
// ─────────────────────────────────────────────

/**
 * Saare plans laao. Pehli baar collection khali ho to
 * DEFAULT_PLANS auto-seed ho jate hain — iske baad
 * CC UI se prices edit kar sakta hai.
 */
export const fetchPlans = async (): Promise<SubscriptionPlan[]> => {
  const snap = await getDocs(collection(db, PLANS_COL));

  if (snap.empty) {
    // First time — defaults seed karo
    await Promise.all(
      DEFAULT_PLANS.map(p =>
        setDoc(doc(db, PLANS_COL, p.id), { ...p, updatedAt: new Date().toISOString() }),
      ),
    );
    return DEFAULT_PLANS;
  }

  const plans: SubscriptionPlan[] = [];
  snap.forEach(d => plans.push({ ...(d.data() as SubscriptionPlan), id: d.id }));

  // Order: monthly → quarterly → yearly
  return plans.sort((a, b) => a.durationMonths - b.durationMonths);
};

/** Plan ka price / details update karo (easy management) */
export const savePlan = async (
  plan: SubscriptionPlan,
  updatedBy: string,
): Promise<void> => {
  if (!plan.price || plan.price < 0) throw new Error('Plan price 0 ya usse zyada hona chahiye.');
  await setDoc(doc(db, PLANS_COL, plan.id), {
    ...plan,
    updatedAt: new Date().toISOString(),
    updatedBy,
  });
};

// ─────────────────────────────────────────────
// CURRENT SUBSCRIPTION (read-only client side)
// ─────────────────────────────────────────────

export const fetchCurrentSubscription = async (): Promise<UnitSubscription | null> => {
  const snap = await getDoc(doc(db, 'subscription', 'current'));
  return snap.exists() ? (snap.data() as UnitSubscription) : null;
};

export interface ActivateOptions {
  paymentMode: string;
  paymentRef: string;
  remarks: string;
  /** Renew me true — naya period purane endDate se shuru hoga (din waste nahi) */
  continueFromCurrentEnd?: boolean;
  currentEndDate?: string;
}

/**
 * Plan activate / renew karo — SERVER-SIDE.
 * Plan, amount aur dates function validate/compute karta hai; client ke
 * bheje hue endDate/amount ko server ignore karta hai.
 * - Fresh: aaj se shuru
 * - Renew (continueFromCurrentEnd): purani endDate ke agle din se
 */
export const activatePlan = async (
  plan: SubscriptionPlan,
  by: string,
  opts: ActivateOptions,
): Promise<UnitSubscription> => {
  const res = await callManageSubscription({
    action: 'activate',
    planId: plan.id,
    paymentMode: opts.paymentMode,
    paymentRef: opts.paymentRef,
    remarks: opts.remarks,
    continueFromCurrentEnd: opts.continueFromCurrentEnd,
  });
  if (!res.subscription) throw new Error('Server ne subscription wapas nahi bheji.');
  void by;
  return res.subscription;
};

/** Current endDate me N mahine add karo (quick extend) — SERVER-SIDE. */
export const extendSubscription = async (
  sub: UnitSubscription,
  months: number,
  by: string,
  remarks: string,
): Promise<UnitSubscription> => {
  if (!Number.isInteger(months) || months < 1 || months > 12) {
    throw new Error('Extend sirf 1–12 mahine ke liye hota hai.');
  }
  const res = await callManageSubscription({ action: 'extend', months, remarks });
  if (!res.subscription) throw new Error('Server ne subscription wapas nahi bheji.');
  void sub; void by;
  return res.subscription;
};

/** Subscription hatao / band karo — SERVER-SIDE. */
export const cancelSubscription = async (
  sub: UnitSubscription,
  by: string,
  remarks: string,
): Promise<void> => {
  await callManageSubscription({ action: 'cancel', remarks });
  void sub; void by;
};

/** First-run pending state (koi plan nahi) — SERVER-SIDE, wizard use karta hai. */
export const initPendingSubscription = async (remarks: string): Promise<UnitSubscription> => {
  const res = await callManageSubscription({ action: 'initPending', remarks });
  if (!res.subscription) throw new Error('Server ne subscription wapas nahi bheji.');
  return res.subscription;
};

/**
 * Owner key ka hash server-side store karo (sirf first-run window me).
 * Wizard key generate karta hai, hash karta hai, aur function ko bhejta hai —
 * plaintext key kabhi Firestore nahi jati.
 */
export const storeOwnerKeyHash = async (params: {
  ownerKeyHash: string; ownerKeySalt: string; ownerKeyAlgo: string; ownerKeyIterations: number;
}): Promise<void> => {
  await callManageSubscription({ action: 'setOwnerKey', ...params });
};

// ─────────────────────────────────────────────
// HISTORY (server likhta hai; client sirf padhta hai)
// ─────────────────────────────────────────────

export const logHistory = async (
  entry: Omit<SubscriptionHistoryEntry, 'id' | 'at'>,
): Promise<void> => {
  await addDoc(collection(db, HISTORY_COL), {
    ...entry,
    at: new Date().toISOString(),
  });
};

export const fetchHistory = async (max = 50): Promise<SubscriptionHistoryEntry[]> => {
  const q = query(collection(db, HISTORY_COL), orderBy('at', 'desc'), limit(max));
  const snap = await getDocs(q);
  const list: SubscriptionHistoryEntry[] = [];
  snap.forEach(d => list.push({ ...(d.data() as Omit<SubscriptionHistoryEntry, 'id'>), id: d.id }));
  return list;
};

/** Firestore cleanup helper (plan update ke waqt) */
export const clearField = deleteField;

// ─────────────────────────────────────────────
// 🔑 OWNER RENEWAL — SERVER-SIDE (payment ke baad, owner key se)
// Key verify server karta hai (hash `subscription/ownerKey` me rehta hai,
// client-readable `subscription/current` me kabhi nahi). Expired ho chuki
// ho to AAJ se fresh period start hota hai; warna existing endDate ke
// aage extend hota hai. Payment verification abhi bhi nahi hai — function
// sirf paymentRef record karta hai (C1 REMAINING, upar dekho).
// ─────────────────────────────────────────────
export const renewWithOwnerKey = async (
  ownerKey: string,
  months: number,
  paymentMode: string,
  paymentRef: string,
): Promise<{ endDate: string }> => {
  if (![1, 3, 12].includes(months)) throw new Error('Renew sirf 1, 3 ya 12 mahine ke liye hota hai.');
  if (!paymentRef.trim()) throw new Error('Payment reference likhna zaroori hai (UPI txn / receipt no).');
  const res = await callManageSubscription({
    action: 'renewWithOwnerKey',
    ownerKey: ownerKey.trim(),
    months,
    paymentMode,
    paymentRef: paymentRef.trim(),
  });
  if (!res.endDate) throw new Error('Server ne nayi end date wapas nahi bheji.');
  return { endDate: res.endDate };
};

// ─────────────────────────────────────────────
// 👑 OWNER-CONFIRMS PAYMENT CLAIMS
// CC bahar (UPI/bank) payment karta hai aur UTR submit karta hai —
// subscription tab bhi nahi badalti jab tak owner confirm na kare.
// ─────────────────────────────────────────────

/**
 * Payment claim submit karo (CC). Server plan catalog se validate karta
 * hai aur `subscriptionPayments` me status 'pending' record banata hai.
 * Ye activate NAHI karta — sirf owner ke confirm ka intezar karta hai.
 */
export const submitPayment = async (
  plan: SubscriptionPlan,
  opts: {
    paymentMode: string;
    paymentRef: string;
    remarks?: string;
    continueFromCurrentEnd?: boolean;
  },
): Promise<SubscriptionPayment> => {
  if (!opts.paymentRef.trim()) throw new Error('Payment reference (UTR / txn id) likhna zaroori hai.');
  const res = await callManageSubscription({
    action: 'submitPayment',
    planId: plan.id,
    paymentMode: opts.paymentMode,
    paymentRef: opts.paymentRef.trim(),
    remarks: opts.remarks ?? '',
    continueFromCurrentEnd: opts.continueFromCurrentEnd,
  });
  if (!res.payment) throw new Error('Server ne payment record wapas nahi bheja.');
  return res.payment;
};

/**
 * Pending payment APPROVE karo (sirf developer/owner). Server plan
 * catalog se activate/renew karta hai aur payment 'approved' mark karta hai.
 */
export const confirmPayment = async (
  paymentId: string,
): Promise<{ subscription: UnitSubscription | null; endDate?: string }> => {
  const res = await callManageSubscription({ action: 'confirmPayment', paymentId });
  return { subscription: res.subscription, endDate: res.endDate };
};

/** Pending payment REJECT karo (sirf developer/owner) — subscription nahi badalti. */
export const rejectPayment = async (paymentId: string, reason: string): Promise<void> => {
  if (!reason.trim()) throw new Error('Reject karne ki wajah likhna zaroori hai.');
  await callManageSubscription({ action: 'rejectPayment', paymentId, reason: reason.trim() });
};

/**
 * Payment claims padho (client read-only; write sirf function karta hai).
 * Composite index se bachne ke liye status filter code me hota hai —
 * query sirf submittedAt order karti hai.
 */
export const fetchPayments = async (
  status?: SubscriptionPaymentStatus,
  max = 50,
): Promise<SubscriptionPayment[]> => {
  const q = query(collection(db, PAYMENTS_COL), orderBy('submittedAt', 'desc'), limit(max));
  const snap = await getDocs(q);
  const list: SubscriptionPayment[] = [];
  snap.forEach(d => list.push({ ...(d.data() as Omit<SubscriptionPayment, 'id'>), id: d.id }));
  return status ? list.filter(p => p.status === status) : list;
};

export { CURRENT_DOC, PLANS_COL, HISTORY_COL, PAYMENTS_COL };
