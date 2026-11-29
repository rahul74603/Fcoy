// ═══════════════════════════════════════════════════════════════════════
// FINANCE READ DATA — fund balances + finance summary for the agent
// ───────────────────────────────────────────────────────────────────────
// Reuses the SAME accounting basis the fund screens use:
//   balance = collections (in) − expenses (out)
// Finance collections are GLOBAL (not batch scoped). Read-only.
// ═══════════════════════════════════════════════════════════════════════

import { collection, getDocs } from 'firebase/firestore';
import { db } from '../../../config/firebase';
import { showDoc } from '../../../utils/devDataFilter';
import { resolveDatePhrase, dateMatches } from './dateResolve';

/**
 * Extract a YYYY-MM-DD date from a finance row. Dates are stored mixed:
 * ISO strings ("2026-09-15"), Firestore Timestamps (toDate()/seconds), or
 * plain Date objects. String(r.date) on a Timestamp gives garbage
 * ("[object Object]" / seconds-since-epoch), which silently zeroed every
 * month total — hence this helper. Exported for the pure-function tests.
 */
export function recordDateISO(r: any): string {
  const v = r?.date ?? r?.expenseDate ?? r?.createdAt ?? null;
  if (!v) return '';
  if (typeof v === 'object' && typeof v.toDate === 'function') {
    const d = v.toDate();
    return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  if (typeof v === 'object' && typeof v.seconds === 'number') {
    return new Date(v.seconds * 1000).toISOString().slice(0, 10);
  }
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

const num = (v: any): number => {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isNaN(n) ? 0 : n;
};

async function fetchAll(collectionName: string): Promise<any[]> {
  try {
    const snap = await getDocs(collection(db, collectionName));
    return snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((r) => showDoc(r as Record<string, unknown>));
  } catch {
    return [];
  }
}

export interface FundBalance {
  fund: string;
  collections: number;
  expenses: number;
  recoveries: number;
  balance: number;
}

const FUNDS: { fund: string; collections: string[]; expenses: string[]; recoveries?: string[] }[] = [
  { fund: 'Mess Fund', collections: ['mess_fund_collections'], expenses: ['mess_fund_expenses'] },
  { fund: 'Training Fund', collections: ['training_fund_collections'], expenses: ['training_fund_expenses'], recoveries: ['training_fund_recoveries'] },
  { fund: 'Company Assets Fund', collections: ['company_assets_collections'], expenses: ['company_assets_expenses'] },
  { fund: 'General Fund', collections: ['general_fund_collections', 'collections'], expenses: ['general_fund_expenses', 'expenses'] },
];

export async function getFundBalance(fundName?: string): Promise<FundBalance[]> {
  const out: FundBalance[] = [];
  for (const f of FUNDS) {
    if (fundName && !f.fund.toLowerCase().includes(fundName.toLowerCase()) &&
        !fundName.toLowerCase().includes(f.fund.split(' ')[0].toLowerCase())) continue;
    let collections = 0;
    for (const c of f.collections) {
      const rows = await fetchAll(c);
      collections += rows.reduce((s, r) => s + num(r.amount), 0);
    }
    let expenses = 0;
    for (const c of f.expenses) {
      const rows = await fetchAll(c);
      expenses += rows.reduce((s, r) => s + num(r.amount), 0);
    }
    let recoveries = 0;
    for (const c of f.recoveries ?? []) {
      const rows = await fetchAll(c);
      recoveries += rows.reduce((s, r) => s + num(r.amount ?? r.paidAmount ?? r.recoveredAmount), 0);
    }
    out.push({ fund: f.fund, collections, expenses, recoveries, balance: collections + recoveries - expenses });
  }
  return out;
}

export interface FinanceSummary {
  totalCollections: number;
  totalExpenses: number;
  totalRecoveries: number;
  netBalance: number;
  monthExpenses: number;
  monthCollections: number;
  topExpenses: { item: string; amount: number }[];
  vendorPaid: { vendor: string; paid: number }[];
  pendingPayments: number;
}

export async function getFinanceSummary(opts: { phrase?: string } = {}): Promise<FinanceSummary> {
  const resolved = opts.phrase ? resolveDatePhrase(opts.phrase) : null;

  const expenseCols = ['mess_fund_expenses', 'training_fund_expenses', 'company_assets_expenses', 'general_fund_expenses', 'expenses'];
  const collectCols = ['mess_fund_collections', 'training_fund_collections', 'company_assets_collections', 'general_fund_collections', 'collections'];

  let allExpenses: any[] = [];
  let allCollections: any[] = [];
  for (const c of expenseCols) allExpenses = allExpenses.concat(await fetchAll(c));
  for (const c of collectCols) allCollections = allCollections.concat(await fetchAll(c));

  const totalExpenses = allExpenses.reduce((s, r) => s + num(r.amount), 0);
  const totalCollections = allCollections.reduce((s, r) => s + num(r.amount), 0);
  // Recoveries are money back in (same basis as getFundBalance).
  const recoveryRows = await fetchAll('training_fund_recoveries');
  const totalRecoveries = recoveryRows.reduce((s, r) => s + num(r.amount ?? r.paidAmount ?? r.recoveredAmount), 0);

  // Date-range filtering: an explicit phrase ("is month", "last month",
  // "15 Sep..") wins; otherwise this month. Uses recordDateISO so
  // Firestore Timestamps filter correctly (the old code stringified
  // r.date, which made every month total silently 0 for Timestamp rows).
  const range = resolved ?? resolveDatePhrase('this month');
  const inRange = (r: any) => {
    if (!range) return true;
    const day = recordDateISO(r);
    if (!day) return false;
    return dateMatches(range, day);
  };
  const monthExpenses = allExpenses
    .filter(inRange)
    .reduce((s, r) => s + num(r.amount), 0);
  const monthCollections = allCollections
    .filter(inRange)
    .reduce((s, r) => s + num(r.amount), 0);

  const topExpenses = [...allExpenses]
    .sort((a, b) => num(b.amount) - num(a.amount))
    .slice(0, 8)
    .map((r) => ({ item: String(r.item ?? r.description ?? r.purpose ?? r.category ?? 'Expense'), amount: num(r.amount) }));

  // Vendor payments
  const vendorPayments = await fetchAll('vendor_payments');
  const vendorMap = new Map<string, number>();
  for (const v of vendorPayments) {
    const name = String(v.vendorName ?? v.vendor ?? 'Vendor');
    vendorMap.set(name, (vendorMap.get(name) ?? 0) + num(v.amount ?? v.paidAmount));
  }
  const vendorEntries = await fetchAll('vendor_entries');
  let pendingPayments = 0;
  for (const e of vendorEntries) {
    // An overpayment must not drive the total negative — clamp per entry.
    pendingPayments += Math.max(0, num(e.dueAmount ?? 0) - num(e.paidAmount ?? 0));
  }

  return {
    totalCollections,
    totalExpenses,
    totalRecoveries,
    netBalance: totalCollections + totalRecoveries - totalExpenses,
    monthExpenses,
    monthCollections,
    topExpenses,
    vendorPaid: [...vendorMap.entries()].map(([vendor, paid]) => ({ vendor, paid })).sort((a, b) => b.paid - a.paid),
    pendingPayments,
  };
}
