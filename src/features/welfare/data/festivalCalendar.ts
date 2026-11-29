// ═══════════════════════════════════════════════════════════
// FESTIVAL / WELFARE CALENDAR — 2026–2030 (generated, data-driven)
// ───────────────────────────────────────────────────────────
// L11: this was a hardcoded 2026–2027 list. It is now generated from the
// small FESTIVAL_TEMPLATES table below — same festival names, same
// 2026/2027 dates and notes as before, extended to 2030.
//   • FIXED festivals (Independence, Republic, Gandhi, Christmas, Lohri,
//     Baisakhi, Bengali New Year) repeat on the same Gregorian date.
//   • VERIFIED lunar dates for 2028–2030 come from panchang-based tables
//     (NomadNums 2026–2036 / Drik Panchang / Adiveda, checked
//     2026-11-29). Eid/Bakrid/Milad/Muharram are moon-dependent ±1 day.
//   • DERIVED dates are anchored to Diwali / Dussehra / Eid (e.g.
//     Dhanteras = Diwali − 2, Chhath = Diwali + 6, Navratri = Dussehra − 9).
//   • LUNAR dates with no published table (Milad, Muharram, Rath Yatra,
//     Onam, Guru Gobind) shift ~11 days earlier per Hijri year — these
//     are ESTIMATES and are marked TENTATIVE in the note.
//   • Every generated date outside the original 2026/2027 list carries a
//     TENTATIVE marker: confirm with unit HQ / panchang before planning.
// Lunar festivals (Eid, Muharram, Milad) ki dates chaand dikhne par 1 din
// aage-peeche ho sakti hain — "TENTATIVE" maan kar unit HQ se confirm karein.
// ═══════════════════════════════════════════════════════════

import type { FestivalDef } from '../types/welfare.types';

const HINDI_BELT = [
  'Bihar', 'Uttar Pradesh', 'Jharkhand', 'Madhya Pradesh',
  'Rajasthan', 'Haryana', 'Delhi', 'Chhattisgarh', 'Uttarakhand',
];

type FestivalRule =
  | 'fixed' | 'lunar' | 'diwali-2' | 'diwali-1' | 'diwali+3' | 'diwali+6'
  | 'dussehra-9' | 'dussehra-1' | 'eid-30';

interface FestivalTemplate {
  slug: string; name: string; hindiName: string; kind: FestivalDef['kind'];
  religions: string[]; states: string[]; mode: 'ANY' | 'ALL';
  welfareNote: string; emoji: string; rule: FestivalRule;
  /** Verified dates (original 2026/2027 list + published 2028–2030 tables). */
  dates: Record<number, string>;
  /** Per-year note overrides (original list had different notes per year). */
  notes?: Record<number, string>;
}

// One row per festival — no new festivals invented. `dates` holds every
// date the original hardcoded list had, plus verified 2028–2030 dates.
const FESTIVAL_TEMPLATES: FestivalTemplate[] = [
  { slug: 'independence', name: 'Independence Day', hindiName: 'स्वतंत्रता दिवस', kind: 'National',
    religions: [], states: [], mode: 'ANY',
    welfareNote: 'Poori company — Flag hoisting, special lunch, sweets distribution.', emoji: '🇮🇳', rule: 'fixed',
    dates: { 2026: '2026-08-15', 2027: '2027-08-15' }, notes: { 2027: 'Poori company — Flag hoisting, special lunch.' },
  },
  { slug: 'gandhi-jayanti', name: 'Gandhi Jayanti', hindiName: 'गांधी जयंती', kind: 'National',
    religions: [], states: [], mode: 'ANY',
    welfareNote: 'Poori company — Shramdaan, special mess menu.', emoji: '🕊️', rule: 'fixed',
    dates: { 2026: '2026-10-02' },
  },
  { slug: 'republic', name: 'Republic Day', hindiName: 'गणतंत्र दिवस', kind: 'National',
    religions: [], states: [], mode: 'ANY',
    welfareNote: 'Poori company — Parade, special lunch, sweets.', emoji: '🇮🇳', rule: 'fixed',
    dates: { 2027: '2027-01-26' },
  },
  { slug: 'raksha-bandhan', name: 'Raksha Bandhan', hindiName: 'रक्षा बंधन', kind: 'Religious',
    religions: ['Hindu', 'Jain', 'Sikh'], states: [], mode: 'ANY',
    welfareNote: 'Ghar se aayi rakhi ki dak time par pahunchayein. Video-call slot dein.', emoji: '🧵', rule: 'lunar',
    dates: { 2026: '2026-08-28', 2028: '2028-08-05', 2029: '2029-08-24', 2030: '2030-08-13' },
  },
  { slug: 'janmashtami', name: 'Krishna Janmashtami', hindiName: 'कृष्ण जन्माष्टमी', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Vrat rakhne walon ke liye phalahaar (fruit / sabudana) ki alag vyavastha.', emoji: '🪈', rule: 'lunar',
    dates: { 2026: '2026-09-04', 2028: '2028-08-13', 2029: '2029-09-01', 2030: '2030-08-21' },
  },
  { slug: 'ganesh-chaturthi', name: 'Ganesh Chaturthi', hindiName: 'गणेश चतुर्थी', kind: 'Religious',
    religions: ['Hindu'], states: ['Maharashtra', 'Goa', 'Karnataka', 'Telangana', 'Andhra Pradesh', 'Gujarat'], mode: 'ANY',
    welfareNote: 'Maharashtra/Goa ke trainees ke liye modak + puja arrangement.', emoji: '🐘', rule: 'lunar',
    dates: { 2026: '2026-09-14', 2028: '2028-08-23', 2029: '2029-09-11', 2030: '2030-09-01' },
  },
  { slug: 'navratri', name: 'Sharad Navratri Begins', hindiName: 'शारदीय नवरात्रि प्रारंभ', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: '9 din vrat — mess me daily phalahaar/satvik thali ka standing order.', emoji: '🪔', rule: 'dussehra-9',
    dates: { 2026: '2026-10-11' },
  },
  { slug: 'durga-ashtami', name: 'Durga Ashtami / Maha Navami', hindiName: 'दुर्गा अष्टमी', kind: 'Regional',
    religions: ['Hindu'], states: ['West Bengal', 'Odisha', 'Assam', 'Tripura', 'Bihar', 'Jharkhand'], mode: 'ALL',
    welfareNote: 'Bengali trainees ke liye Durga Puja — bhog + cultural evening.', emoji: '🛕', rule: 'dussehra-1',
    dates: { 2026: '2026-10-19' },
  },
  { slug: 'dussehra', name: 'Dussehra / Vijayadashami', hindiName: 'दशहरा', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Shastra Puja + company-wide special dinner.', emoji: '🏹', rule: 'lunar',
    dates: { 2026: '2026-10-20', 2028: '2028-09-27', 2029: '2029-10-16', 2030: '2030-10-06' },
  },
  { slug: 'dhanteras', name: 'Dhanteras', hindiName: 'धनतेरस', kind: 'Religious',
    religions: ['Hindu', 'Jain'], states: [], mode: 'ANY',
    welfareNote: 'Diwali week shuru — canteen stock aur advance pay ka intezaam.', emoji: '🪙', rule: 'diwali-2',
    dates: { 2026: '2026-11-06' },
  },
  { slug: 'kali-puja', name: 'Kali Puja', hindiName: 'काली पूजा', kind: 'Regional',
    religions: ['Hindu'], states: ['West Bengal', 'Assam', 'Tripura', 'Odisha'], mode: 'ALL',
    welfareNote: 'Bengali trainees — Kali Puja bhog aur puja samagri.', emoji: '🌺', rule: 'diwali-1',
    dates: { 2026: '2026-11-07' },
  },
  { slug: 'diwali', name: 'Diwali / Deepavali', hindiName: 'दीपावली', kind: 'Religious',
    religions: ['Hindu', 'Sikh', 'Jain', 'Buddhist'], states: [], mode: 'ANY',
    welfareNote: 'Sabse bada welfare event — mithai, diya, extra grant, ghar call slots.', emoji: '🪔', rule: 'lunar',
    dates: { 2026: '2026-11-08', 2027: '2027-10-29', 2028: '2028-10-17', 2029: '2029-11-05', 2030: '2030-10-26' }, notes: { 2027: 'Mithai, diya, extra welfare grant, ghar call slots.' },
  },
  { slug: 'bhai-dooj', name: 'Bhai Dooj', hindiName: 'भाई दूज', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Ghar par phone call ka extra slot.', emoji: '🎁', rule: 'diwali+3',
    dates: { 2026: '2026-11-11' },
  },
  { slug: 'chhath', name: 'Chhath Puja', hindiName: 'छठ पूजा', kind: 'Regional',
    religions: ['Hindu'], states: ['Bihar', 'Jharkhand', 'Uttar Pradesh'], mode: 'ALL',
    welfareNote: '36-ghante nirjala vrat — thekua saamagri, ghat/water-point arrangement, duty relief.', emoji: '🌅', rule: 'diwali+6',
    dates: { 2026: '2026-11-15', 2027: '2027-11-04' }, notes: { 2027: 'Thekua saamagri + ghat arrangement + duty relief.' },
  },
  { slug: 'makar-sankranti', name: 'Makar Sankranti / Pongal / Bihu', hindiName: 'मकर संक्रांति', kind: 'Harvest',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Til-gud / khichdi / pongal — region wise alag mess menu.', emoji: '🪁', rule: 'lunar',
    dates: { 2026: '2026-01-14', 2027: '2027-01-15', 2028: '2028-01-15', 2029: '2029-01-14', 2030: '2030-01-14' },
  },
  { slug: 'shivratri', name: 'Maha Shivaratri', hindiName: 'महाशिवरात्रि', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Vrat walon ke liye phalahaar; raat ki duty me relief.', emoji: '🔱', rule: 'lunar',
    dates: { 2026: '2026-02-15', 2027: '2027-03-06', 2028: '2028-02-23', 2029: '2029-02-11', 2030: '2030-03-02' },
  },
  { slug: 'holi', name: 'Holi', hindiName: 'होली', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Gujiya + rang; company-wide milan samaroh.', emoji: '🎨', rule: 'lunar',
    dates: { 2026: '2026-03-04', 2027: '2027-03-22', 2028: '2028-03-11', 2029: '2029-03-01', 2030: '2030-03-20' },
  },
  { slug: 'ram-navami', name: 'Ram Navami', hindiName: 'राम नवमी', kind: 'Religious',
    religions: ['Hindu'], states: [], mode: 'ANY',
    welfareNote: 'Vrat / bhandara arrangement.', emoji: '🏹', rule: 'lunar',
    dates: { 2026: '2026-03-26', 2027: '2027-04-15', 2028: '2028-04-04', 2029: '2029-03-25', 2030: '2030-04-14' },
  },
  { slug: 'bengali-new-year', name: 'Poila Boishakh / Bohag Bihu', hindiName: 'पोइला बोइशाख / बिहू', kind: 'Regional',
    religions: [], states: ['West Bengal', 'Assam', 'Tripura'], mode: 'ANY',
    welfareNote: 'Bengali & Assamese trainees — naya saal, special sweets (mishti).', emoji: '🎊', rule: 'fixed',
    dates: { 2027: '2027-04-15' },
  },
  { slug: 'rath-yatra', name: 'Jagannath Rath Yatra', hindiName: 'रथ यात्रा', kind: 'Regional',
    religions: ['Hindu'], states: ['Odisha', 'West Bengal', 'Gujarat'], mode: 'ALL',
    welfareNote: 'Odia trainees — mahaprasad arrangement.', emoji: '🛕', rule: 'lunar',
    dates: { 2027: '2027-07-05' },
  },
  { slug: 'onam', name: 'Onam', hindiName: 'ओणम', kind: 'Harvest',
    religions: [], states: ['Kerala', 'Puducherry'], mode: 'ANY',
    welfareNote: 'Kerala ke trainees — Onam Sadhya (kela patte par thali).', emoji: '🌸', rule: 'lunar',
    dates: { 2027: '2027-09-12' },
  },
  { slug: 'milad', name: 'Milad-un-Nabi (Eid-e-Milad)', hindiName: 'ईद-ए-मिलाद', kind: 'Religious',
    religions: ['Muslim'], states: [], mode: 'ANY',
    welfareNote: 'TENTATIVE (chaand par nirbhar). Namaz ke liye time + special meal.', emoji: '🕌', rule: 'lunar',
    dates: { 2026: '2026-08-26', 2027: '2027-08-15' }, notes: { 2027: 'TENTATIVE. Independence Day ke saath — dono ka combined plan.' },
  },
  { slug: 'eid-fitr', name: 'Eid-ul-Fitr (Ramzan Eid)', hindiName: 'ईद-उल-फ़ितर', kind: 'Religious',
    religions: ['Muslim'], states: [], mode: 'ANY',
    welfareNote: 'TENTATIVE. Poore Ramzan sehri (subah) + iftar (shaam) ka mess schedule badlein. Eid par sewaiyan.', emoji: '🌙', rule: 'lunar',
    dates: { 2026: '2026-03-21', 2027: '2027-03-10', 2028: '2028-02-27', 2029: '2029-02-15', 2030: '2030-02-04' },
  },
  { slug: 'ramzan', name: 'Ramzan Begins', hindiName: 'रमज़ान प्रारंभ', kind: 'Religious',
    religions: ['Muslim'], states: [], mode: 'ANY',
    welfareNote: 'TENTATIVE. 30 din — sehri/iftar timing, roza rakhne walon ki PT load review.', emoji: '🌙', rule: 'eid-30',
    dates: { 2027: '2027-02-09' },
  },
  { slug: 'bakrid', name: 'Eid-ul-Adha (Bakrid)', hindiName: 'बकरीद', kind: 'Religious',
    religions: ['Muslim'], states: [], mode: 'ANY',
    welfareNote: 'TENTATIVE. Namaz slot + special meal.', emoji: '🕌', rule: 'lunar',
    dates: { 2026: '2026-05-27', 2027: '2027-05-17', 2028: '2028-05-06', 2029: '2029-04-25', 2030: '2030-04-14' },
  },
  { slug: 'muharram', name: 'Muharram', hindiName: 'मुहर्रम', kind: 'Religious',
    religions: ['Muslim'], states: [], mode: 'ANY',
    welfareNote: 'TENTATIVE. Shok ka mahina — samuhik programme se parhez, duty adjust.', emoji: '🕌', rule: 'lunar',
    dates: { 2027: '2027-06-16' },
  },
  { slug: 'guru-nanak', name: 'Guru Nanak Jayanti (Gurpurab)', hindiName: 'गुरु नानक जयंती', kind: 'Religious',
    religions: ['Sikh'], states: ['Punjab', 'Chandigarh', 'Haryana', 'Delhi'], mode: 'ANY',
    welfareNote: 'Langar arrangement + Gurudwara visit ke liye transport/leave.', emoji: '🪯', rule: 'lunar',
    dates: { 2026: '2026-11-24', 2027: '2027-11-14', 2028: '2028-11-02', 2029: '2029-11-21', 2030: '2030-11-10' }, notes: { 2027: 'Langar arrangement + Gurudwara visit.' },
  },
  { slug: 'guru-gobind', name: 'Guru Gobind Singh Jayanti', hindiName: 'गुरु गोबिंद सिंह जयंती', kind: 'Religious',
    religions: ['Sikh'], states: [], mode: 'ANY',
    welfareNote: 'Langar + prabhat pheri ke liye samay.', emoji: '🪯', rule: 'lunar',
    dates: { 2027: '2027-01-15' },
  },
  { slug: 'lohri', name: 'Lohri', hindiName: 'लोहड़ी', kind: 'Harvest',
    religions: ['Sikh', 'Hindu'], states: ['Punjab', 'Haryana', 'Himachal Pradesh', 'Chandigarh', 'Delhi', 'Jammu & Kashmir'], mode: 'ALL',
    welfareNote: 'Punjab/Haryana trainees — bonfire evening, rewri-gajak-moongphali.', emoji: '🔥', rule: 'fixed',
    dates: { 2027: '2027-01-13' },
  },
  { slug: 'baisakhi', name: 'Baisakhi / Vaisakhi', hindiName: 'बैसाखी', kind: 'Harvest',
    religions: ['Sikh'], states: ['Punjab', 'Haryana', 'Chandigarh', 'Himachal Pradesh'], mode: 'ANY',
    welfareNote: 'Punjabi trainees — Khalsa Sajna Diwas, langar + bhangra evening.', emoji: '🌾', rule: 'fixed',
    dates: { 2027: '2027-04-14' },
  },
  { slug: 'christmas', name: 'Christmas', hindiName: 'क्रिसमस', kind: 'Religious',
    religions: ['Christian'], states: [], mode: 'ANY',
    welfareNote: 'Church visit ke liye transport/leave + cake aur special dinner.', emoji: '🎄', rule: 'fixed',
    dates: { 2026: '2026-12-25', 2027: '2027-12-25' }, notes: { 2027: 'Church visit + cake aur special dinner.' },
  },
  { slug: 'good-friday', name: 'Good Friday', hindiName: 'गुड फ्राइडे', kind: 'Religious',
    religions: ['Christian'], states: [], mode: 'ANY',
    welfareNote: 'Prarthana ke liye samay; upvaas walon ka alag menu.', emoji: '✝️', rule: 'lunar',
    dates: { 2026: '2026-04-03', 2027: '2027-03-26', 2028: '2028-04-14', 2029: '2029-03-30', 2030: '2030-04-19' },
  },
  { slug: 'easter', name: 'Easter Sunday', hindiName: 'ईस्टर', kind: 'Religious',
    religions: ['Christian'], states: [], mode: 'ANY',
    welfareNote: 'Church visit + special breakfast.', emoji: '🐣', rule: 'lunar',
    dates: { 2027: '2027-03-28', 2028: '2028-04-16', 2029: '2029-04-01', 2030: '2030-04-21' },
  },
  { slug: 'buddha-purnima', name: 'Buddha Purnima', hindiName: 'बुद्ध पूर्णिमा', kind: 'Religious',
    religions: ['Buddhist'], states: [], mode: 'ANY',
    welfareNote: 'Vihar visit + satvik bhojan.', emoji: '☸️', rule: 'lunar',
    dates: { 2026: '2026-05-01', 2027: '2027-05-20', 2028: '2028-05-08', 2029: '2029-05-27', 2030: '2030-05-17' },
  },
  { slug: 'mahavir-jayanti', name: 'Mahavir Jayanti', hindiName: 'महावीर जयंती', kind: 'Religious',
    religions: ['Jain'], states: [], mode: 'ANY',
    welfareNote: 'Jain trainees — shuddh satvik (bina pyaz-lehsun) thali.', emoji: '🕉️', rule: 'lunar',
    dates: { 2026: '2026-03-31', 2027: '2027-04-19', 2028: '2028-04-07', 2029: '2029-04-26', 2030: '2030-04-16' },
  },
];

const YEARS = [2026, 2027, 2028, 2029, 2030] as const;

const shiftDays = (iso: string, days: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** Date for one template in one year, or null if it cannot be derived. */
const dateForYear = (t: FestivalTemplate, year: number, anchors: Record<string, string>): string | null => {
  if (t.dates[year]) return t.dates[year];
  if (t.rule === 'fixed') {
    const first = Object.values(t.dates).sort()[0];
    return `${year}-${first.slice(5)}`;
  }
  // Anchor-based rules (derived from that year's Diwali / Dussehra / Eid).
  const anchor = (key: string, delta: number) => (anchors[key] ? shiftDays(anchors[key], delta) : null);
  switch (t.rule) {
    case 'diwali-2': return anchor('diwali', -2);
    case 'diwali-1': return anchor('diwali', -1);
    case 'diwali+3': return anchor('diwali', 3);
    case 'diwali+6': return anchor('diwali', 6);
    case 'dussehra-9': return anchor('dussehra', -9);
    case 'dussehra-1': return anchor('dussehra', -1);
    case 'eid-30': return anchor('eid-fitr', -30);
    case 'lunar': {
      // Hijri year is ~11 days shorter: shift from the nearest verified year.
      const known = Object.entries(t.dates).map(([y, d]) => [Number(y), d] as const).sort((a, b) => a[0] - b[0]);
      if (!known.length) return null;
      const nearest = known.reduce((best, cur) => Math.abs(cur[0] - year) < Math.abs(best[0] - year) ? cur : best);
      return shiftDays(nearest[1], (year - nearest[0]) * -11);
    }
    default: return null;
  }
};

const buildCalendar = (): FestivalDef[] => {
  const out: FestivalDef[] = [];
  for (const year of YEARS) {
    // Anchors for this year first (Diwali/Dussehra/Eid are verified or lunar).
    const anchors: Record<string, string> = {};
    for (const t of FESTIVAL_TEMPLATES) {
      if (['diwali', 'dussehra', 'eid-fitr'].includes(t.slug)) {
        const d = dateForYear(t, year, {});
        if (d) anchors[t.slug] = d;
      }
    }
    for (const t of FESTIVAL_TEMPLATES) {
      const date = dateForYear(t, year, anchors);
      if (!date) continue;
      const isOriginal = Boolean(t.dates[year]) && year <= 2027;
      const note = t.notes?.[year] ?? t.welfareNote;
      out.push({
        id: `${t.slug}-${year}`,
        name: t.name,
        hindiName: t.hindiName,
        date,
        kind: t.kind,
        religions: [...t.religions],
        states: [...t.states],
        mode: t.mode,
        welfareNote: isOriginal ? note : `${note} (TENTATIVE — ${year} ki date panchang / unit HQ se confirm karein.)`,
        emoji: t.emoji,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

export const FESTIVAL_CALENDAR: FestivalDef[] = buildCalendar();

/** Hindi-belt helper (agar future me naya festival add karna ho) */
export const HINDI_BELT_STATES = HINDI_BELT;

/** Per-head default welfare budget (₹) — Settings se override ho sakta hai */
export const DEFAULT_PER_HEAD_BUDGET: Record<string, number> = {
  National:  120,
  Religious: 200,
  Regional:  180,
  Harvest:   150,
};
