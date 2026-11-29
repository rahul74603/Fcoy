// ═══════════════════════════════════════════════════════════════════════
// DATE INTELLIGENCE — natural-language Hindi/English business dates
// ───────────────────────────────────────────────────────────────────────
// Deterministic local-date resolution for "aaj/kal/parso/Monday/this week".
// Uses the application's LOCAL date convention (YYYY-MM-DD business date),
// never UTC string splitting. All outputs are local calendar dates.
// ═══════════════════════════════════════════════════════════════════════

import { localDateISOString } from '../../../utils/localDate';

export interface ResolvedDate {
  kind: 'day' | 'week' | 'month';
  /** YYYY-MM-DD for 'day' */
  dateISO?: string;
  /** inclusive range [from, to] YYYY-MM-DD for week/month */
  fromISO?: string;
  toISO?: string;
  /** human label used in replies */
  label: string;
  relative?: string; // 'today' | 'tomorrow' | 'yesterday' | ...
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0, ravivaar: 0, ravivar: 0, itwaar: 0,
  monday: 1, somvaar: 1, somvar: 1, peer: 1,
  tuesday: 2, mangalvaar: 2, mangalvar: 2,
  wednesday: 3, budhvaar: 3, budhvar: 3,
  thursday: 4, guruvaar: 4, guruvar: 4,
  friday: 5, shukravaar: 5, shukravar: 5, juma: 5,
  saturday: 6, shanivaar: 6, shanivar: 6,
};


/** Resolve a natural-language phrase into a concrete local date/range. */
export function resolveDatePhrase(text: string, now: Date = new Date()): ResolvedDate | null {
  const t = ` ${text.toLowerCase().trim()} `;

  const pad = (d: Date) => localDateISOString(d);
  const d = (offset: number): Date => {
    const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    dt.setDate(dt.getDate() + offset);
    return dt;
  };
  const dFrom = (base: Date, offset: number): Date => {
    const dt = new Date(base.getFullYear(), base.getMonth(), base.getDate());
    dt.setDate(dt.getDate() + offset);
    return dt;
  };

  // ── Relative days ──
  if (/\b(aaj|aj|today)\b/.test(t)) {
    return { kind: 'day', dateISO: pad(now), label: 'aaj (today)', relative: 'today' };
  }
  if (/\b(bita kal|beeta kal|yesterday)\b/.test(t)) {
    return { kind: 'day', dateISO: pad(d(-1)), label: 'kal (yesterday)', relative: 'yesterday' };
  }
  // ── "kal" is AMBIGUOUS in Hindi (tomorrow AND yesterday). ──────────
  // DOCUMENTED RULE (H14): disambiguate by tense / context, never guess.
  //   • past-tense markers (tha/thi/the, hua/hui/hue, gaya/gayi/gaye,
  //     kiya/kiye, "absent the", "chhutti thi" …) → YESTERDAY.
  //   • future/schedule markers (hoga/hogi/honge, schedule/program,
  //     training/class, "kab") or explicit "tomorrow" → TOMORROW.
  //   • bare "kal" with NO tense/context cue → null (caller must ASK the
  //     user which day they mean; silently picking a day was the old bug).
  if (/\bkal\b/.test(t)) {
    const pastTense = /\b(tha|thi|the|hua|hui|hue|gaya|gayi|gaye|kiya|kiye|kara|kare|hua tha|thi kal|absent|present|chhutti|leave)\b/.test(t);
    const futureCtx = /\b(tomorrow|hoga|hogi|honge|karna|karenge|schedule|program|programme|training|class|kab|aayega|aayegi|hone wala|hone wali)\b/.test(t);
    if (pastTense && !futureCtx) {
      return { kind: 'day', dateISO: pad(d(-1)), label: 'kal (yesterday)', relative: 'yesterday' };
    }
    if (futureCtx) {
      return { kind: 'day', dateISO: pad(d(1)), label: 'kal (tomorrow)', relative: 'tomorrow' };
    }
    // Ambiguous bare "kal" — ask instead of guessing.
    return null;
  }
  if (/\btomorrow\b/.test(t)) {
    return { kind: 'day', dateISO: pad(d(1)), label: 'tomorrow', relative: 'tomorrow' };
  }
  if (/\b(parso|parsun|day after tomorrow)\b/.test(t)) {
    return { kind: 'day', dateISO: pad(d(2)), label: 'parso (day after tomorrow)', relative: 'dat' };
  }
  if (/\b(narso|3 din baad|three days)\b/.test(t)) {
    return { kind: 'day', dateISO: pad(d(3)), label: '3 din baad' };
  }

  // ── This / next week ──
  if (/\b(this week|is hafte|is hafta|current week)\b/.test(t)) {
    const monday = startOfWeek(now, 1); // weeks run Mon–Sun in this ERP
    return {
      kind: 'week',
      fromISO: pad(monday), toISO: pad(dFrom(monday, 6)),
      label: 'is hafta (this week, Mon–Sun)',
    };
  }
  if (/\b(next week|agle hafte|agla hafta)\b/.test(t)) {
    const monday = dFrom(startOfWeek(now, 1), 7);
    return {
      kind: 'week',
      fromISO: pad(monday), toISO: pad(dFrom(monday, 6)),
      label: 'agle hafta (next week)',
    };
  }
  if (/\b(last week|pichhle hafte|pichla hafta)\b/.test(t)) {
    const monday = dFrom(startOfWeek(now, 1), -7);
    return {
      kind: 'week',
      fromISO: pad(monday), toISO: pad(dFrom(monday, 6)),
      label: 'pichhle hafta (last week)',
    };
  }

  // ── This / last month ──
  if (/\b(this month|is mahine|is maheene|current month|abhi ka mahina)\b/.test(t)) {
    const from = new Date(now.getFullYear(), now.getMonth(), 1);
    const to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return { kind: 'month', fromISO: pad(from), toISO: pad(to), label: 'is mahine (this month)' };
  }
  if (/\b(last month|pichhle mahine|pichla mahina)\b/.test(t)) {
    const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const to = new Date(now.getFullYear(), now.getMonth(), 0);
    return { kind: 'month', fromISO: pad(from), toISO: pad(to), label: 'pichhle mahine (last month)' };
  }

  // ── Named weekday (Monday / somvaar …), with optional next ──
  const wantNext = /\b(next|agla|aane wala)\b/.test(t);
  for (const [word, dow] of Object.entries(WEEKDAYS)) {
    if (new RegExp(`\\b${word}\\b`).test(t)) {
      const cur = now.getDay();
      let delta: number;
      if (wantNext) {
        // "next <weekday>" = that weekday of NEXT week (weeks run Mon-Sun):
        // anchor on next week's Monday, then add the weekday offset.
        // From Sunday, "next Monday" is tomorrow (the Monday of next week);
        // from Monday, "next Tuesday" is +8 days (not +1); from Monday,
        // "next Monday" is +7. The old formula ((dow-cur+7)%7)+7 got the
        // Sunday case wrong (it gave +8 for next Monday).
        const nextMonday = dFrom(startOfWeek(now, 1), 7);
        const offset = (dow + 6) % 7; // Mon=0 … Sun=6
        return { kind: 'day', dateISO: pad(dFrom(nextMonday, offset)), label: `next ${word}` };
      } else {
        // Nearest future occurrence; if today IS that weekday, mean today.
        delta = (dow - cur + 7) % 7;
      }
      const label = wantNext ? `next ${word}` : word;
      return { kind: 'day', dateISO: pad(d(delta)), label };
    }
  }

  // ── Explicit date: 15 September / 15 Sep / 2026-09-15 ──
  // Invalid dates are REJECTED (null) instead of rolling over:
  // new Date(2026, 8, 32) silently becomes Oct 2 — never do that.
  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const y = parseInt(iso[1], 10), mo = parseInt(iso[2], 10), dy = parseInt(iso[3], 10);
    const check = new Date(y, mo - 1, dy);
    if (check.getFullYear() !== y || check.getMonth() !== mo - 1 || check.getDate() !== dy) return null;
    return { kind: 'day', dateISO: `${iso[1]}-${iso[2]}-${iso[3]}`, label: iso[0] };
  }

  const m = t.match(/\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (m) {
    const day = parseInt(m[1], 10);
    const mon = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(m[2]);
    let year = now.getFullYear();
    const candidate = new Date(year, mon, day);
    // Reject impossible days (32 Sep, 31 Feb, 29 Feb on a non-leap year…).
    if (candidate.getMonth() !== mon || candidate.getDate() !== day) return null;
    if (candidate < now && /\b(next|aane wala)\b/.test(t)) year += 1;
    const dt = new Date(year, mon, day);
    if (dt.getMonth() !== mon || dt.getDate() !== day) return null;
    return { kind: 'day', dateISO: pad(dt), label: `${day} ${m[2]} ${year}` };
  }

  return null;
}


/** First day of the week containing `now`, starting on `firstDow` (0=Sun, 1=Mon…). */
export function startOfWeek(now: Date, firstDow: number): Date {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = d.getDay(); // 0 Sun
  const diff = (day - firstDow + 7) % 7; // days since the week's first day
  d.setDate(d.getDate() - diff);
  return d;
}


/** True when an ISO date string falls inside a resolved range/day. */
export function dateMatches(resolved: ResolvedDate, isoDate: string | undefined | null): boolean {
  if (!isoDate) return false;
  const day = String(isoDate).slice(0, 10);
  if (resolved.kind === 'day') return day === resolved.dateISO;
  if (resolved.fromISO && resolved.toISO) {
    return day >= resolved.fromISO && day <= resolved.toISO;
  }
  return false;
}
