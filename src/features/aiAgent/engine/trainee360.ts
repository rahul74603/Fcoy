// ═══════════════════════════════════════════════════════════════════════
// TRAINEE 360° — one structured profile from authorized collections
// ───────────────────────────────────────────────────────────────────────
// Aggregates the data the ERP already holds for a trainee into a compact,
// useful summary (profile / attendance / training / leave / performance /
// kit). Read-only; every read goes through the same scope rules.
// ═══════════════════════════════════════════════════════════════════════

import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../../config/firebase';
import { showDoc } from '../../../utils/devDataFilter';
import type { ResolvedTrainee } from './entityResolve';
import { maskPhone } from './redact';

const norm = (v: any) => String(v ?? '').trim().toLowerCase();
const num = (v: any) => {
  const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, ''));
  return Number.isNaN(n) ? 0 : n;
};

/** Latest-first sort key for a row (date / testDate / createdAt, any shape). */
function rowTime(r: any): number {
  const v = r?.date ?? r?.testDate ?? r?.examDate ?? r?.createdAt ?? null;
  if (!v) return 0;
  if (typeof v === 'object' && typeof v.toDate === 'function') return v.toDate().getTime();
  if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

/** Server-side fetch for one trainee: where('chestNo','==',chest) plus a
 * name fallback query (traineeName == name) merged in. No full-collection
 * scan. `orderBy` on a date field would need a composite index for the
 * where+orderBy pair, so "latest" is picked by an in-memory date sort
 * (rowTime) over the already chest-scoped rows. */
async function fetchForPerson(collectionName: string, chest: string, name: string): Promise<any[]> {
  try {
    const byChest = await getDocs(query(collection(db, collectionName), where('chestNo', '==', chest)));
    let rows = byChest.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (name) {
      const byName = await getDocs(query(collection(db, collectionName), where('traineeName', '==', name)));
      const seen = new Set(rows.map((r) => r.id));
      for (const d of byName.docs) {
        if (!seen.has(d.id)) rows.push({ id: d.id, ...d.data() });
      }
    }
    return rows.filter((r) => showDoc(r as Record<string, unknown>));
  } catch {
    return [];
  }
}

export interface Trainee360 {
  profile: Record<string, any>;
  attendance: { todayCode: string; absentRecords: number; leaveRecords: number };
  performance: { fptStatus?: string; weeklyTests: number; weeklyPass: number; latestMarks?: string };
  medical: any[];
  kit: { issued: boolean; items: { item: string; size?: string; qty: number; date?: string }[] };
  documentsComplete?: boolean;
}

export async function getTrainee360(t: ResolvedTrainee): Promise<Trainee360> {
  const chest = String(t.chestNo);
  const name = norm(t.name);
  const matchPerson = (r: any) =>
    norm(r.chestNo) === norm(chest) ||
    (name && norm(r.traineeName) === name);

  const [absent, medical, fpt, weekly, issues] = await Promise.all([
    fetchForPerson('absentRecords', chest, name),
    fetchForPerson('medicalRecords', chest, name),
    fetchForPerson('fptRecords', chest, name),
    fetchForPerson('weeklyTestRecords', chest, name),
    fetchForPerson('issue_records', chest, name),
  ]);

  // The trainee row itself: direct doc read, not a collection scan.
  let traineeRow: any = {};
  try {
    const tSnap = await getDoc(doc(db, 'trainees', t.id));
    if (tSnap.exists()) traineeRow = tSnap.data() as any;
  } catch { /* ignore */ }

  const abs = absent.filter(matchPerson);
  const med = medical.filter(matchPerson).slice(0, 5).map((r) => ({
    complaint: r.complaint, diagnosis: r.diagnosis, status: r.status, date: r.date,
  }));

  // Latest first (by date) — "latest" used to be fptRows[0] of an
  // unordered full-collection fetch, i.e. an arbitrary row.
  const fptRows = fpt.filter(matchPerson).sort((a, b) => rowTime(b) - rowTime(a));
  const fptStatus = fptRows[0]?.overallStatus ?? fptRows[0]?.fptResult ?? traineeRow.fptResult;

  const weeklyRows = weekly.filter(matchPerson).sort((a, b) => rowTime(b) - rowTime(a));
  // Registry field for a weekly pass is `status` ("Pass"/"Fail") — the old
  // code checked overallStatus/weeklyExamResult, which the registry does
  // not carry, so weeklyPass was (almost) always 0.
  const weeklyPass = weeklyRows.filter((r) =>
    /pass/i.test(String(r.status ?? r.overallStatus ?? r.weeklyExamResult ?? ''))).length;
  const latestMarks = weeklyRows[0]?.totalMarks ?? weeklyRows[0]?.weeklyExamMarks;

  // Kit issues for this trainee
  const kitItems: Trainee360['kit']['items'] = [];
  for (const iss of issues) {
    const isThis = norm(iss.chestNo) === norm(chest) ||
      (iss.traineeName && norm(iss.traineeName) === name) ||
      (iss.traineeId && iss.traineeId === t.id);
    if (!isThis) continue;
    const items = Array.isArray(iss.issuedItems) ? iss.issuedItems : [];
    for (const it of items) {
      kitItems.push({
        item: it.itemName ?? it.item ?? 'item',
        size: it.assignedSize ?? it.size,
        qty: num(it.quantity ?? 1) || 1,
        date: String(iss.issueDate ?? iss.date ?? '').slice(0, 10),
      });
    }
  }

  return {
    profile: {
      name: traineeRow.name ?? t.name,
      chestNo: chest,
      rank: traineeRow.rank ?? t.rank,
      platoon: traineeRow.platoon ?? t.platoon,
      section: traineeRow.section,
      state: traineeRow.state,
      district: traineeRow.district,
      fatherName: traineeRow.fatherName,
      // PII: full mobile never goes to the LLM — last 4 digits only.
      // Aadhaar is never included in this profile at all.
      mobileNo: traineeRow.mobileNo ? maskPhone(traineeRow.mobileNo) : undefined,
      bloodGroup: traineeRow.bloodGroup,
      batch: traineeRow.batchNumber ?? t.batchNumber ?? t.batchId,
      medStat: traineeRow.medStat,
    },
    attendance: {
      todayCode: traineeRow.attn ?? 'P',
      absentRecords: abs.filter((r) => /A/.test(String(r.type ?? 'A'))).length,
      leaveRecords: abs.filter((r) => /L/.test(String(r.type ?? ''))).length,
    },
    performance: {
      fptStatus,
      weeklyTests: weeklyRows.length,
      weeklyPass,
      latestMarks: latestMarks ? String(latestMarks) : undefined,
    },
    medical: med,
    kit: {
      issued: Boolean(traineeRow.kitIssued) || kitItems.length > 0,
      items: kitItems,
    },
    documentsComplete: traineeRow.docsComplete,
  };
}
