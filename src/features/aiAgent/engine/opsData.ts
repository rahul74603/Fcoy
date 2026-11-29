// ═══════════════════════════════════════════════════════════════════════
// OPERATIONAL READ DATA — training schedule + attendance for the agent
// ───────────────────────────────────────────────────────────────────────
// Read-only, authoritative Firestore reads, batch-scoped via the trusted
// agent context (NOT a model-supplied batchId). Date logic uses the local
// business date.
// ═══════════════════════════════════════════════════════════════════════

import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '../../../config/firebase';
import { showDoc } from '../../../utils/devDataFilter';
import type { AgentContext } from './agentContext';
import { resolveDatePhrase, dateMatches, type ResolvedDate } from './dateResolve';

const norm = (v: any) => String(v ?? '').trim().toLowerCase();

/** Server-side batch scoping for ops reads: single authorized batch →
 * where('batchId','==',…); SO with ≤10 batches → where('batchId','in',…).
 * CC / >10-batch SO keep the capped fetch + in-memory scope filter. */
async function fetchScoped(collectionName: string, ctx: AgentContext): Promise<any[]> {
  let snap;
  if (!ctx.isCC && ctx.isSO && (ctx.inspectionScope ?? []).length >= 1 && (ctx.inspectionScope ?? []).length <= 10) {
    snap = await getDocs(query(collection(db, collectionName), where('batchId', 'in', ctx.inspectionScope as string[])));
  } else if (!ctx.isCC && !ctx.isSO && ctx.selectedBatch) {
    snap = await getDocs(query(collection(db, collectionName), where('batchId', '==', ctx.selectedBatch.id)));
  } else {
    snap = await getDocs(collection(db, collectionName));
  }
  const rows: any[] = [];
  snap.docs.forEach((d) => {
    const data = d.data() as Record<string, any>;
    if (!showDoc(data)) return;
    const bid = String(data.batchId ?? '');
    if (ctx.isCC) { rows.push({ id: d.id, ...data }); return; }
    if (ctx.isSO) {
      if ((ctx.inspectionScope ?? []).includes(bid)) rows.push({ id: d.id, ...data });
      return;
    }
    if (ctx.selectedBatch && bid === ctx.selectedBatch.id) rows.push({ id: d.id, ...data });
  });
  return rows;
}

export interface ScheduleEntry {
  date: string;
  time?: string;
  subject?: string;
  instructor?: string;
  location?: string;
  batchNumber?: string;
  source: 'training_schedule' | 'weeklyPrograms';
}

/**
 * Training schedule for a natural date phrase ("aaj/kal/Monday/15 Sep").
 * Reads both training_schedule (date-field rows) and weeklyPrograms
 * (day-array documents). Returns entries for the CURRENT scope only.
 */
export async function getTrainingScheduleFor(
  ctx: AgentContext,
  phrase: string,
): Promise<{ resolved: ResolvedDate | null; entries: ScheduleEntry[]; note?: string }> {
  const trimmed = String(phrase ?? '').trim();
  const resolved = trimmed ? resolveDatePhrase(trimmed) : null;
  if (!resolved) {
    // Unparseable / ambiguous date (e.g. bare "kal") — do NOT silently
    // answer for today. Ask the user to clarify instead.
    return {
      resolved: null, entries: [],
      note: `"${trimmed}" ka date clear nahi hai — "kal" ka matlab aaj se pehle wala din bhi ho sakta hai aur aane wala bhi. Exact date ya din batao (jaise "kal ka schedule" ya "kal absent the").`,
    };
  }

  const entries: ScheduleEntry[] = [];

  // 1) training_schedule — rows carry a date
  try {
    const sched = await fetchScoped('training_schedule', ctx);
    for (const s of sched) {
      const day = String(s.date ?? '').slice(0, 10);
      if (dateMatches(resolved, day) || (resolved.kind === 'day' && day === resolved.dateISO)) {
        entries.push({
          date: day, time: s.time, subject: s.subject,
          instructor: s.instructor ?? s.ustad, location: s.location ?? s.venue,
          batchNumber: s.batchNumber, source: 'training_schedule',
        });
      }
    }
  } catch { /* collection may not exist yet */ }

  // 2) weeklyPrograms — documents with fromDate/toDate + schedule array.
  // Real shape: schedule = [{ day: 'Monday', sessions: [{ time, subject, … }] }]
  // (NOT flat {day,time,subject} rows — the old code read item.time/item.subject
  // off the day object and got undefined for every session.)
  try {
    const weeks = await fetchScoped('weeklyPrograms', ctx);
    for (const w of weeks) {
      const from = String(w.fromDate ?? '').slice(0, 10);
      const to = String(w.toDate ?? '').slice(0, 10);
      if (resolved.kind === 'day' && resolved.dateISO) {
        if (from && to && (resolved.dateISO < from || resolved.dateISO > to)) continue;
      }
      if (resolved.kind === 'week' && resolved.fromISO && resolved.toISO) {
        // kind:'week' must be date-range checked: a program only counts
        // when its [fromDate,toDate] overlaps the requested week.
        if (from && to && (to < resolved.fromISO || from > resolved.toISO)) continue;
      }
      const arr = Array.isArray(w.schedule) ? w.schedule : [];
      for (const dayItem of arr) {
        const sessions = Array.isArray(dayItem.sessions) ? dayItem.sessions : [];
        if (sessions.length) {
          // Nested shape: one entry per session of the matching day.
          if (!dayMatches(dayItem, resolved)) continue;
          for (const s of sessions) {
            entries.push({
              date: resolved.dateISO ?? from,
              time: s.time ?? s.period,
              subject: s.subject ?? s.activity ?? s.topic ?? s.customSubject,
              instructor: s.instructor ?? s.ustad ?? s.staffName ??
                (Array.isArray(s.assignedPersons) ? s.assignedPersons.map((p: any) => `${p.rank ?? ''} ${p.name ?? ''}`.trim()).join(', ') : undefined),
              location: s.location ?? s.venue ?? s.ground ?? s.area,
              batchNumber: w.batchNumber,
              source: 'weeklyPrograms',
            });
          }
        } else {
          // Legacy flat shape: {day, time, subject} on the item itself.
          const dayEntry = dayMatches(dayItem, resolved);
          if (dayEntry) {
            entries.push({
              date: resolved.dateISO ?? from,
              time: dayItem.time ?? dayItem.period,
              subject: dayItem.subject ?? dayItem.activity ?? dayItem.topic,
              instructor: dayItem.instructor ?? dayItem.ustad ?? dayItem.staffName,
              location: dayItem.location ?? dayItem.venue ?? dayItem.ground,
              batchNumber: w.batchNumber,
              source: 'weeklyPrograms',
            });
          }
        }
      }
    }
  } catch { /* ignore */ }

  const batchLabel = ctx.selectedBatch?.batchNumber ??
    (ctx.batchMode === 'all' ? 'All Batches' : 'scope');
  const note = entries.length === 0
    ? `No training schedule recorded for ${batchLabel} on ${resolved.label}.`
    : undefined;

  return { resolved, entries, note };
}

function dayMatches(item: any, resolved: ResolvedDate): boolean {
  // weeklyProgram items often carry a day name or date
  const itemDate = String(item.date ?? item.day ?? '').slice(0, 10);
  if (resolved.kind === 'day' && itemDate && itemDate === resolved.dateISO) return true;
  // weekday-name fallback for week-range documents
  if (resolved.kind === 'day' && resolved.dateISO) {
    const dow = new Date(resolved.dateISO + 'T00:00:00').getDay();
    const names = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    const dn = norm(item.dayName ?? item.day ?? item.weekday);
    if (dn && (dn === names[dow] || dn === names[dow].slice(0, 3))) return true;
  }
  if (resolved.kind === 'week') return true; // a week query returns the whole program
  return false;
}

// ───────────────────────────────────────────────────────────────────────
// ATTENDANCE
// ───────────────────────────────────────────────────────────────────────
export interface AttendanceSummary {
  total: number;
  present: number;
  absent: number;
  onLeave: number;
  sick: number;
  other: number;
  absentList: { chestNo?: string; name?: string; reason?: string; platoon?: string }[];
  presentPct: number;
}

export async function getAttendanceSummary(
  ctx: AgentContext,
  opts: { phrase?: string; traineeChest?: string } = {},
): Promise<AttendanceSummary> {
  const trainees = await fetchScoped('trainees', ctx);
  const resolved = opts.phrase ? resolveDatePhrase(opts.phrase) : null;

  // trainees.attn is TODAY's marker only. For any other requested date
  // it must NOT be used — counts come from the dated absentRecords for
  // that day instead (present = total − recorded absent/leave/sick).
  const requestedISO = resolved?.kind === 'day' ? resolved.dateISO : undefined;
  const isToday = !requestedISO || requestedISO === ctx.todayISO;

  // absentRecords carry history; only dated records matching the requested
  // day/range count. Undated records are "current open absences" — they
  // count only for today, and never for a trainee marked Present.
  let absents: any[] = [];
  try {
    absents = await fetchScoped('absentRecords', ctx);
    if (resolved) {
      absents = absents.filter((a) => {
        const day = String(a.date ?? a.absentDate ?? '').slice(0, 10);
        if (day) return dateMatches(resolved, day);
        return isToday; // undated = current open absence (today only)
      });
    } else {
      absents = absents.filter((a) => {
        const day = String(a.date ?? a.absentDate ?? '').slice(0, 10);
        return !day || day === ctx.todayISO;
      });
    }
  } catch { /* ignore */ }

  const count = { P: 0, A: 0, L: 0, S: 0, other: 0 };
  const absentList: AttendanceSummary['absentList'] = [];
  const attnByChest = new Map<string, string>();
  for (const t of trainees) attnByChest.set(String(t.chestNo), String(t.attn ?? 'P').toUpperCase());

  if (isToday) {
    for (const t of trainees) {
      if (opts.traineeChest && String(t.chestNo) !== String(opts.traineeChest)) continue;
      const code = String(t.attn ?? 'P').toUpperCase();
      if (code === 'P') count.P++;
      else if (code === 'A') { count.A++; absentList.push({ chestNo: t.chestNo, name: t.name, reason: 'Absent', platoon: t.platoon }); }
      else if (code === 'L') { count.L++; absentList.push({ chestNo: t.chestNo, name: t.name, reason: 'Leave', platoon: t.platoon }); }
      else if (code === 'S' || code === 'M' || code === 'H') { count.S++; absentList.push({ chestNo: t.chestNo, name: t.name, reason: code, platoon: t.platoon }); }
      else count.other++;
    }
  } else {
    // Non-today date: today's marker is irrelevant; present = total − dated absences.
    // (A trainee with several records that day counts once.)
    const seenAbsent = new Set<string>();
    count.P = trainees.length;
    for (const a of absents) {
      const chest = String(a.chestNo ?? '');
      if (seenAbsent.has(chest)) continue;
      seenAbsent.add(chest);
      const t = trainees.find((x) => String(x.chestNo) === chest);
      const code = String(a.type ?? 'A').toUpperCase();
      count.P = Math.max(0, count.P - 1);
      if (code === 'L') count.L++;
      else if (code === 'S' || code === 'M' || code === 'H') count.S++;
      else count.A++;
      absentList.push({ chestNo: chest, name: a.traineeName ?? t?.name, reason: a.reason ?? code, platoon: a.platoon ?? t?.platoon });
    }
    const total = trainees.length;
    const present = count.P;
    return {
      total,
      present,
      absent: count.A,
      onLeave: count.L,
      sick: count.S,
      other: count.other,
      absentList: absentList.slice(0, 60),
      presentPct: total ? Math.round((present / total) * 100) : 0,
    };
  }

  // Merge recorded absences not reflected in today's marker — but NEVER
  // for a trainee marked Present today (the old code merged undated
  // absentRecords for present trainees too).
  for (const a of absents) {
    const chest = String(a.chestNo ?? '');
    if (attnByChest.get(chest) === 'P') continue;
    if (!absentList.some((x) => x.chestNo === chest)) {
      const code = String(a.type ?? 'A').toUpperCase();
      absentList.push({ chestNo: chest, name: a.traineeName, reason: a.reason ?? code, platoon: a.platoon });
    }
  }

  const total = trainees.length;
  const present = count.P;
  return {
    total,
    present,
    absent: count.A,
    onLeave: count.L,
    sick: count.S,
    other: count.other,
    absentList: absentList.slice(0, 60),
    presentPct: total ? Math.round((present / total) * 100) : 0,
  };
}
