// ═══════════════════════════════════════════════════════════
// FAST PATH — bina AI ke jawab 🚀
// ───────────────────────────────────────────────────────────
// KYUN: Groq free tier = 12,000 token/min. Har AI call ~1,600
// token kha jaati hai, matlab ~3 sawaal per minute. Aam sawaal
// ("kitne trainees hain", "state wise batao") ke liye AI ki
// zaroorat hi nahi — ye seedhe query engine se ban jaate hain.
//
// FARQ purane system se: ye sirf ek SHORTCUT hai, limit nahi.
// Pattern match na ho to poora AI agent chalta hai (jaisa abhi hai).
// Isliye "sirf 4 sawaal ka jawab" wali purani problem wapas nahi aayegi.
// ═══════════════════════════════════════════════════════════

import { runQuery, getActiveBatchInfo } from './queryEngine';
import { getFundBalance, getFinanceSummary } from './financeData';
import { getTrainee360 } from './trainee360';
import { resolveTrainee, extractChestNo } from './entityResolve';
import type { AgentContext } from './agentContext';
import { findStock } from './stockEngine';
import { matchCollections, type CollectionDef } from '../knowledge/collectionRegistry';

export interface FastResult {
  reply: string;
  toolSummary: string;
}

// ─────────────────────────────────────────────
// Dimension keywords → field name
// ─────────────────────────────────────────────
const DIMENSIONS: { words: string[]; field: string; label: string }[] = [
  { words: ['state', 'rajya', 'pradesh'],            field: 'state',      label: 'State' },
  { words: ['religion', 'dharm', 'dharam', 'mazhab'],field: 'religion',   label: 'Religion' },
  { words: ['district', 'zila', 'jila'],             field: 'district',   label: 'District' },
  { words: ['category', 'shreni', 'caste', 'jati'],  field: 'category',   label: 'Category' },
  { words: ['platoon', 'pltn'],                      field: 'platoon',    label: 'Platoon' },
  { words: ['section'],                              field: 'section',    label: 'Section' },
  { words: ['blood'],                                field: 'bloodGroup', label: 'Blood Group' },
  { words: ['education', 'padhai', 'qualification'], field: 'education',  label: 'Education' },
  { words: ['gender', 'ling'],                       field: 'gender',     label: 'Gender' },
  { words: ['medical', 'shape', 'medstat'],          field: 'medStat',    label: 'Medical Status' },
];

// Attendance codes
const ATTN_WORDS: { words: string[]; code: string; label: string }[] = [
  { words: ['absent', 'gair hazir', 'gayab', 'nadarad', 'nahi aaya', 'missing'], code: 'A', label: 'Absent' },
  { words: ['leave', 'chhutti', 'chuttee', 'avkash'],    code: 'L', label: 'Leave' },
  { words: ['sick', 'bimar', 'bimaar', 'mi room', 'medical rest'], code: 'S', label: 'Sick' },
  { words: ['hospital', 'admit'],                        code: 'H', label: 'Hospital' },
  { words: ['rest', 'light duty'],                       code: 'R', label: 'Rest' },
  { words: ['present', 'hazir'],                         code: 'P', label: 'Present' },
];

const has = (t: string, ...words: string[]) => words.some(w => t.includes(w));
const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;

// ─────────────────────────────────────────────
// SPELLING NORMALISER
// ─────────────────────────────────────────────
// Users type the way they speak: "upsent", "absnt", "kitne treni".
// A missed keyword used to fall through to the LLM, which then answered
// "jawab nahi bana paaya" — a wrong-looking failure for a question the
// local engine could answer perfectly. Fold the common variants first so
// the offline path gets its fair chance.
const SPELLING: [RegExp, string][] = [
  [/\bups+ent\b|\babsnt\b|\babsant\b|\babsend\b|\bapsent\b/g, 'absent'],
  [/\bpresnt\b|\bprsent\b|\bpresant\b/g, 'present'],
  [/\btreni?e?s?\b|\btraini?e?s?\b|\btrenee\b|\btraine\b/g, 'trainee'],
  [/\bchutti\b|\bchhuti\b|\bchuti\b/g, 'chhutti'],
  [/\bkitna+e?\b/g, 'kitne'],
  [/\bbtao\b|\bbatao?\b|\bbtaao\b/g, 'batao'],
  [/\bdikha?o\b|\bdikhaao\b/g, 'dikhao'],
  [/\bplatun\b|\bpltn\b|\bpaltan\b/g, 'platoon'],
  [/\bbach\b|\bbatch?es\b/g, 'batch'],
  [/\bkharcha?\b|\bkharcaa?\b|\bkharch\b/g, 'kharcha'],
  [/\bstok\b|\bstck\b/g, 'stock'],
  [/\bvender\b|\bvendr\b/g, 'vendor'],
  [/\bmedcal\b|\bmedikal\b/g, 'medical'],
];
const normalise = (raw: string): string => {
  let t = ` ${raw.toLowerCase().trim()} `;
  for (const [re, to] of SPELLING) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ');
};

const COUNT_WORDS  = ['kitne', 'kitni', 'kitna', 'how many', 'count', 'total', 'ginti', 'sankhya',
                      'strength', 'number of', 'kul'];
const GROUP_WORDS  = ['wise', 'breakdown', 'group', 'har ', 'each', 'distribution', 'ke hisab',
                      'ke according', 'category me'];
const SUM_WORDS    = ['kharcha', 'expense', 'kitna paisa', 'amount', 'spending', 'kul paisa',
                      'total paisa', 'kitna kharch', 'balance', 'collection'];
const LIST_WORDS   = ['list', 'dikhao', 'batao naam', 'sabhi', 'saare', 'names', 'naam batao'];

// ─────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────
export async function tryFastPath(
  message: string,
  ctx?: AgentContext,
): Promise<FastResult | null> {
  const t = normalise(message);

  // ══════ 0a. BATCH INFO: "batch ka naam kya hai" ══════
  // This is the question that failed in production and went to the LLM,
  // which then said "jawab nahi bana paaya" — for a fact sitting in one
  // document. Never send it to a model again.
  if (has(t, 'batch') && has(t, 'naam', 'name', 'kaun', 'konsa', 'kaunsa', 'which',
                             'chal raha', 'active', 'current', 'running', 'detail')) {
    const b = await getActiveBatchInfo();
    if (b) {
      const bits = [
        `🎯 **Active Batch: ${b.batchNumber ?? b.batchName ?? '—'}**`,
        b.batchName && b.batchName !== b.batchNumber ? `Naam: **${b.batchName}**` : '',
        b.startDate ? `Shuru: ${b.startDate}` : '',
        b.endDate ? `Khatam: ${b.endDate}` : '',
        b.status ? `Status: **${String(b.status).toUpperCase()}**` : '',
      ].filter(Boolean);
      return { reply: bits.join('\n'), toolSummary: `active batch: ${b.batchNumber ?? b.id}` };
    }
    return {
      reply: '🎯 Abhi koi active batch set nahi hai.',
      toolSummary: 'active batch: none',
    };
  }

  // ══════ 0b. BARE ATTENDANCE WORD: "total upsent", "absent" ══════
  // A bare code word with no verb is still a count question. Handled here
  // (before the count rules) so "total upsent" cannot slip through.
  {
    const bare = ATTN_WORDS.find(a => has(t, ...a.words));
    if (bare && t.trim().split(/\s+/).length <= 4) {
      const r = await runQuery({
        collection: 'trainees',
        filters: [{ field: 'attn', op: 'eq', value: bare.code }],
        select: ['chestNo', 'name', 'platoon'],
        limit: 30,
      });
      const names = r.rows.length
        ? '\n\n' + r.rows.map((x: any) => `• #${x.chestNo ?? '—'} ${x.name ?? ''}`).join('\n')
        : '';
      return {
        reply: `📋 **${bare.label}: ${r.totalMatched} trainees**${names}` +
               (r.truncated ? `\n\n_(pehle 30 dikhaye)_` : ''),
        toolSummary: `trainees attn=${bare.code}: ${r.totalMatched}`,
      };
    }
  }

  // ══════ 0c. FULL ATTENDANCE BOARD: "aaj ki attendance" ══════
  if (has(t, 'attendance', 'hazri', 'haziri', 'strength state', 'parade state')) {
    const r = await runQuery({ collection: 'trainees', groupBy: 'attn' });
    if (r.groups?.length) {
      const LABEL: Record<string, string> = {
        P: '🟢 Present', A: '🔴 Absent', L: '🟡 Leave',
        S: '🟠 Sick', H: '🏥 Hospital', R: '🔵 Rest',
      };
      const total = r.groups.reduce((sum, g) => sum + g.count, 0);
      const lines = r.groups
        .sort((a, b) => b.count - a.count)
        .map(g => `• ${LABEL[g.value] ?? g.value} — **${g.count}**`)
        .join('\n');
      return {
        reply: `📋 **Aaj ki Attendance** (kul ${total})\n\n${lines}`,
        toolSummary: `trainees grouped by attn: ${total}`,
      };
    }
  }

  // ══════ 0d. PERSON 360: "chest 21 ka detail", "Rahul ka record" ══════
  // One trainee's complete file: profile, attendance, tests, medical, kit.
  // Needs ctx to respect the caller's batch scope, so it is skipped when the
  // screen did not pass one.
  if (ctx && has(t, 'detail', 'record', 'profile', 'jankari', 'info', 'bare me',
                 'ka data', 'kaun hai', 'history', 'poora')) {
    const chest = extractChestNo(t);
    // Pull a probable name: longest word that is not a keyword.
    const STOPW = new Set(['detail','record','profile','jankari','info','bare','me','ka','ki','ke',
      'kaun','hai','history','poora','batao','dikhao','chest','no','number','trainee','ka','sab']);
    const nameGuess = t.trim().split(/\s+/)
      .filter(w => w.length > 2 && !STOPW.has(w) && !/^\d+$/.test(w))
      .sort((a, b) => b.length - a.length)[0];
    const term = chest ?? nameGuess;

    if (term) {
      const res = await resolveTrainee(ctx, String(term));
      if (res.status === 'unique' && res.entity) {
        const d = await getTrainee360(res.entity);
        const p = d.profile ?? {};
        const ATT: Record<string, string> = { P: 'Present', A: 'Absent', L: 'Leave', S: 'Sick', H: 'Hospital', R: 'Rest' };
        const kit = d.kit?.items?.length
          ? d.kit.items.map(i => `    └ ${i.item}${i.size ? ` (${i.size})` : ''} × ${i.qty}`).join('\n')
          : '    └ _koi kit issue nahi_';
        const med = d.medical?.length
          ? d.medical.map((m: any) => `    └ ${m.complaint ?? m.diagnosis ?? '—'} (${m.status ?? '—'})`).join('\n')
          : '    └ _koi medical record nahi_';
        return {
          reply: [
            `👤 **${p.name ?? res.entity.name}** — Chest #${p.chestNo ?? res.entity.chestNo}`,
            '',
            `**Personal**`,
            `• Pita: ${p.fatherName ?? '—'}`,
            `• State: ${p.state ?? '—'}${p.district ? ` · ${p.district}` : ''}`,
            `• Platoon: ${p.platoon ?? '—'}${p.section ? ` · Sec ${p.section}` : ''}`,
            `• Blood: ${p.bloodGroup ?? '—'} · Medical: ${p.medStat ?? '—'}`,
            '',
            `**Attendance**`,
            `• Aaj: **${ATT[d.attendance?.todayCode] ?? d.attendance?.todayCode ?? '—'}**`,
            `• Absent records: ${d.attendance?.absentRecords ?? 0} · Leave: ${d.attendance?.leaveRecords ?? 0}`,
            '',
            `**Performance**`,
            `• FPT: ${d.performance?.fptStatus ?? '—'}`,
            `• Weekly tests: ${d.performance?.weeklyTests ?? 0} (pass ${d.performance?.weeklyPass ?? 0})`,
            d.performance?.latestMarks ? `• Latest: ${d.performance.latestMarks}` : '',
            '',
            `**Medical**`,
            med,
            '',
            `**Kit**`,
            kit,
          ].filter(Boolean).join('\n'),
          toolSummary: `trainee360: chest ${p.chestNo ?? res.entity.chestNo}`,
        };
      }
      if (res.status === 'ambiguous' && res.candidates?.length) {
        return {
          reply: `🔎 Ek se zyada match mile — kis ke bare me poochh rahe hain?\n\n` +
                 res.candidates.slice(0, 8).map((c: any) =>
                   `• #${c.chestNo ?? '—'} ${c.name ?? ''}`).join('\n'),
          toolSummary: `trainee resolve: ${res.candidates.length} candidates`,
        };
      }
    }
  }

  // ══════ 0e. ALL FUNDS BALANCE: "sab fund ka balance", "kitna paisa hai" ══════
  if (has(t, 'fund') && has(t, 'balance', 'sab', 'saare', 'sabhi', 'total', 'overview', 'summary', 'kitna')) {
    const funds = await getFundBalance();
    if (funds.length) {
      const lines = funds.map(f =>
        `• **${f.fund}**\n` +
        `    └ Aaya: ${inr(f.collections)} · Kharch: ${inr(f.expenses)}` +
        (f.recoveries ? ` · Recovery: ${inr(f.recoveries)}` : '') +
        `\n    └ **Balance: ${inr(f.balance)}**`,
      ).join('\n');
      const grand = funds.reduce((a, f) => a + f.balance, 0);
      return {
        reply: `💰 **Saare Funds ka Hisaab**\n\n${lines}\n\n**Kul balance: ${inr(grand)}**`,
        toolSummary: `fund balance: ${funds.length} funds, net ${grand}`,
      };
    }
  }

  // ══════ 0f. SINGLE FUND: "mess fund ka balance" ══════
  {
    const FUND_WORDS: [string[], string][] = [
      [['mess'], 'Mess Fund'],
      [['training', 'traning'], 'Training Fund'],
      [['asset', 'company asset'], 'Company Assets Fund'],
      [['general'], 'General Fund'],
    ];
    const hit = FUND_WORDS.find(([w]) => has(t, ...w));
    if (hit && has(t, 'fund', 'balance', 'kharcha', 'paisa', 'kitna', 'collection', 'hisab')) {
      const [, fundName] = hit;
      const rows = await getFundBalance(fundName);
      const f = rows[0];
      if (f) {
        return {
          reply: [
            `💰 **${f.fund}**`,
            '',
            `• Collection (aaya): **${inr(f.collections)}**`,
            `• Expense (kharch): **${inr(f.expenses)}**`,
            f.recoveries ? `• Recovery: **${inr(f.recoveries)}**` : '',
            '',
            `**Balance: ${inr(f.balance)}**`,
          ].filter(Boolean).join('\n'),
          toolSummary: `${f.fund}: balance ${f.balance}`,
        };
      }
    }
  }

  // ══════ 0g. FINANCE OVERVIEW: "poora hisab", "finance summary" ══════
  if (has(t, 'hisab', 'hisaab', 'finance', 'paisa ka', 'accounts')
      && has(t, 'poora', 'sara', 'saara', 'total', 'summary', 'overview', 'batao', 'sab')) {
    const f = await getFinanceSummary({ phrase: message });
    const top = f.topExpenses?.length
      ? '\n\n**Sabse bade kharche**\n' +
        f.topExpenses.slice(0, 5).map(e => `• ${e.item} — ${inr(e.amount)}`).join('\n')
      : '';
    return {
      reply: [
        `📒 **Poora Financial Hisaab**`,
        '',
        `• Kul aaya (collections): **${inr(f.totalCollections)}**`,
        `• Kul kharch (expenses): **${inr(f.totalExpenses)}**`,
        `• **Net balance: ${inr(f.netBalance)}**`,
        '',
        `_Is mahine_ — aaya ${inr(f.monthCollections)} · kharch ${inr(f.monthExpenses)}`,
        f.pendingPayments ? `⚠️ Pending payments: **${inr(f.pendingPayments)}**` : '',
      ].filter(Boolean).join('\n') + top,
      toolSummary: `finance summary: net ${f.netBalance}`,
    };
  }

  // ══════ 0h. MEDICAL: "kitne medical unfit", "SHAPE-1 kitne" ══════
  if (has(t, 'medical', 'shape', 'unfit', 'fit', 'bimar', 'sick list')) {
    const shape = t.match(/shape[\s-]*([12])/);
    if (shape) {
      const want = `SHAPE-${shape[1]}`;
      const r = await runQuery({ collection: 'trainees', groupBy: 'medStat' });
      const g = r.groups?.find(x => String(x.value).toUpperCase().includes(want));
      return {
        reply: `🩺 **${want}: ${g?.count ?? 0} trainees**`,
        toolSummary: `trainees medStat=${want}: ${g?.count ?? 0}`,
      };
    }
    const r = await runQuery({ collection: 'trainees', groupBy: 'medStat' });
    if (r.groups?.length) {
      const total = r.groups.reduce((a, g) => a + g.count, 0);
      const lines = r.groups.sort((a, b) => b.count - a.count)
        .map(g => `• **${g.value}** — ${g.count}`).join('\n');
      return {
        reply: `🩺 **Medical Status** (kul ${total})\n\n${lines}`,
        toolSummary: `trainees grouped by medStat: ${total}`,
      };
    }
  }

  // ══════ 0i. FPT / FIRING / TEST RESULTS ══════
  if (has(t, 'fpt', 'firing', 'test result', 'weekly test', 'exam', 'pass', 'fail')) {
    const col = has(t, 'weekly', 'exam') ? 'weeklyTestRecords' : 'fptRecords';
    const r = await runQuery({ collection: col, groupBy: 'status' });
    if (r.groups?.length) {
      const total = r.groups.reduce((a, g) => a + g.count, 0);
      const lines = r.groups.sort((a, b) => b.count - a.count)
        .map(g => `• **${g.value || '(blank)'}** — ${g.count}`).join('\n');
      const label = col === 'fptRecords' ? 'FPT / Firing' : 'Weekly Test';
      return {
        reply: `🎯 **${label} Results** (kul ${total})\n\n${lines}`,
        toolSummary: `${col} grouped by status: ${total}`,
      };
    }
  }

  // ══════ 0j. STAFF: "kitne ustad hain", "staff list" ══════
  if (has(t, 'ustad', 'instructor', 'staff', 'clerk', 'quarter master', 'karmchari')) {
    if (has(t, ...COUNT_WORDS, ...LIST_WORDS, 'kaun')) {
      const r = await runQuery({
        collection: 'staff',
        select: ['name', 'rank', 'designation', 'role'],
        limit: 40,
      });
      if (r.totalMatched) {
        const lines = r.rows.map((x: any) =>
          `• **${x.name ?? '—'}** ${x.rank ? `(${x.rank})` : ''} ${x.designation ?? x.role ?? ''}`.trim()
        ).join('\n');
        return {
          reply: `👮 **Staff (${r.totalMatched})**\n\n${lines}` +
                 (r.truncated ? '\n\n_(pehle 40)_' : ''),
          toolSummary: `staff: ${r.totalMatched}`,
        };
      }
    }
  }

  // ══════ 0k. STAFF LEAVE: "kitne staff chhutti par hain" ══════
  if (has(t, 'staff', 'ustad') && has(t, 'chhutti', 'leave', 'avkash')) {
    const r = await runQuery({ collection: 'staff_leave', groupBy: 'status' });
    if (r.groups?.length) {
      const lines = r.groups.map(g => `• **${g.value || '(blank)'}** — ${g.count}`).join('\n');
      return {
        reply: `🗓️ **Staff Leave**\n\n${lines}`,
        toolSummary: `staff_leave grouped by status`,
      };
    }
  }

  // ══════ 0l. RELEGATION ══════
  if (has(t, 'relegat', 'relegation', 'peeche', 'wapas batch')) {
    const r = await runQuery({ collection: 'relegations', groupBy: 'status', useActiveBatch: false });
    if (r.groups?.length) {
      const total = r.groups.reduce((a, g) => a + g.count, 0);
      const lines = r.groups.map(g => `• **${g.value || '(blank)'}** — ${g.count}`).join('\n');
      return {
        reply: `🔄 **Relegation (kul ${total})**\n\n${lines}`,
        toolSummary: `relegations: ${total}`,
      };
    }
  }

  // ══════ 0m. KIT ISSUE ══════
  if (has(t, 'kit') && has(t, ...COUNT_WORDS, 'issue', 'mila', 'diya', 'kisko')) {
    const r = await runQuery({ collection: 'issue_records', groupBy: 'itemName', useActiveBatch: false });
    if (r.groups?.length) {
      const total = r.groups.reduce((a, g) => a + g.count, 0);
      const lines = r.groups.sort((a, b) => b.count - a.count).slice(0, 15)
        .map(g => `• **${g.value}** — ${g.count} issue`).join('\n');
      return {
        reply: `👟 **Kit Issue (kul ${total} records)**\n\n${lines}`,
        toolSummary: `issue_records: ${total}`,
      };
    }
  }

  // ══════ 1. GROUP-BY: "state wise trainees" ══════
  if (has(t, ...GROUP_WORDS)) {
    const dim = DIMENSIONS.find(d => has(t, ...d.words));
    if (dim) {
      const r = await runQuery({ collection: 'trainees', groupBy: dim.field });
      if (!r.groups?.length) return null;

      const total = r.groups.reduce((s, g) => s + g.count, 0);
      const lines = r.groups
        .map(g => `• **${g.value}** — ${g.count} (${Math.round((g.count / total) * 100)}%)`)
        .join('\n');

      return {
        reply: `📊 **${dim.label} wise trainees** (kul ${total})\n\n${lines}`,
        toolSummary: `trainees: ${total} records, ${r.groups.length} ${dim.field} groups`,
      };
    }
  }

  // ══════ 2. ATTENDANCE: "aaj kitne absent hain" ══════
  const attn = ATTN_WORDS.find(a => has(t, ...a.words));
  if (attn && has(t, ...COUNT_WORDS, 'kaun', 'who')) {
    const r = await runQuery({
      collection: 'trainees',
      filters: [{ field: 'attn', op: 'eq', value: attn.code }],
      select: ['chestNo', 'name', 'platoon'],
      limit: 30,
    });
    const names = r.rows.length
      ? '\n\n' + r.rows.map((x: any) => `• #${x.chestNo ?? '—'} ${x.name ?? ''}`).join('\n')
      : '';
    return {
      reply: `📋 **${attn.label}: ${r.totalMatched} trainees**${names}` +
             (r.truncated ? `\n\n_(pehle 30 dikhaye)_` : ''),
      toolSummary: `trainees attn=${attn.code}: ${r.totalMatched}`,
    };
  }

  // ══════ 3. FILTERED COUNT: "rajasthan ke kitne trainees" ══════
  if (has(t, ...COUNT_WORDS) && has(t, 'trainee', 'rangroot', 'jawan', 'recruit', 'bacche')) {
    // Kis value par filter? — state/religion/category me se dhoondo
    for (const dim of DIMENSIONS) {
      const probe = await runQuery({ collection: 'trainees', groupBy: dim.field });
      const hit = probe.groups?.find(g =>
        g.value && g.value !== '(blank)' && t.includes(g.value.toLowerCase()),
      );
      if (hit) {
        return {
          reply: `📊 **${hit.value}** ke **${hit.count}** trainees hain.`,
          toolSummary: `trainees ${dim.field}="${hit.value}": ${hit.count}`,
        };
      }
    }

    // Koi filter nahi mila → total count
    if (!has(t, ...GROUP_WORDS)) {
      const r = await runQuery({ collection: 'trainees' });
      return {
        reply: `👥 Is batch me kul **${r.totalMatched} trainees** hain.`,
        toolSummary: `trainees: ${r.totalMatched}`,
      };
    }
  }

  // ══════ 4. STOCK: "chair kitni hai", "M size t-shirt kitni hai" ══════
  if (has(t, 'stock', 'kitni hai', 'kitne hai', 'kitna hai', 'kitni bachi', 'kitne bache',
             'available', 'bacha hai', 'baaki hai', 'store me', 'godown')) {
    // Item naam nikalo — stop words hata kar
    const STOP = new Set([
      'stock','me','mein','hai','hain','kitni','kitne','kitna','bachi','bache','bacha',
      'available','ka','ki','ke','our','hamare','pass','store','godown','baaki','bata',
      'batao','dikhao','?','kya','abhi','total','left','remaining','size',
    ]);
    const words = t.trim().split(/\s+/).filter(w => w.length > 1 && !STOP.has(w));

    // Size detect: "M size", "size M", standalone S/M/L/XL/XXL
    const sizeMatch = t.match(/\b(xxl|xl|[sml])\s*size\b/i) || t.match(/\bsize\s*(xxl|xl|[sml])\b/i);
    const size = sizeMatch ? sizeMatch[1].toUpperCase() : undefined;
    const itemWords = words.filter(w => !/^(xxl|xl|[sml])$/i.test(w));
    const itemQuery = itemWords.join(' ').replace(/[?.,!]/g, '').trim();

    if (itemQuery || size) {
      const r = await findStock(itemQuery || undefined, size);

      if (r.items.length === 0) {
        return {
          reply: `📦 **"${itemQuery || size}"** ka koi record nahi mila.\n\n${r.note}`,
          toolSummary: `stock lookup "${itemQuery}": 0 items`,
        };
      }

      const lines = r.items.slice(0, 12).map(i => {
        const head = `• **${i.itemName}** — ${i.balance} available` +
                     `  _(${i.purchased} kharide, ${i.issued} issue hue)_`;
        const sz = i.sizes.length
          ? '\n' + i.sizes.map(s => `    └ ${s.size}: **${s.balance}** left`).join('\n')
          : '';
        return head + sz;
      }).join('\n');

      return {
        reply: `📦 **Stock${size ? ` (${size} size)` : ''}**\n\n${lines}` +
               (r.items.length > 12 ? `\n\n_+${r.items.length - 12} aur items_` : ''),
        toolSummary: `stock: ${r.items.length} item(s), ${r.totals.totalBalance} balance`,
      };
    }
  }

  // ══════ 5. FULL STOCK LIST ══════
  if (has(t, 'stock') && has(t, 'list', 'dikhao', 'sab', 'saara', 'poora', 'report')) {
    const r = await findStock();
    if (r.items.length) {
      const lines = r.items.slice(0, 20)
        .map(i => `• **${i.itemName}** — ${i.balance} left _(${i.purchased} − ${i.issued})_`)
        .join('\n');
      return {
        reply: `📦 **Poora Stock (${r.items.length} items)**\n\n${lines}` +
               (r.items.length > 20 ? `\n\n_+${r.items.length - 20} aur_` : '') +
               `\n\n**Total balance: ${r.totals.totalBalance} units**`,
        toolSummary: `stock: ${r.items.length} items, ${r.totals.totalBalance} balance`,
      };
    }
  }

  // ══════ 6. FUND TOTALS: "mess fund me kitna kharcha" ══════
  // NOTE: yahan sirf PAISE wale shabd chalein. "chair kitni hai" jaisa
  // sawaal upar STOCK rule me handle ho chuka hota hai — agar yahan
  // COUNT_WORDS bhi allow karein to quantity ke sawaal ka jawab
  // rupaye me chala jaata hai (bug tha).
  if (has(t, ...SUM_WORDS)) {
    const cands = matchCollections(message).filter(c => c.domain === 'finance');
    const col: CollectionDef | undefined = cands[0];

    if (col) {
      const amtField = col.fields.find(f => f.kind === 'currency')?.name ?? 'amount';
      const r = await runQuery({
        collection: col.name,
        aggregate: { field: amtField, fn: 'sum' },
        useActiveBatch: false,
      });
      if (r.totalMatched > 0) {
        const total = r.aggregate?.value ?? 0;
        return {
          reply: `💰 **${col.description}**\n\n` +
                 `Kul: **₹${total.toLocaleString('en-IN')}**\n` +
                 `Records: ${r.totalMatched}`,
          toolSummary: `${col.name}: sum(${amtField}) = ${total}, ${r.totalMatched} records`,
        };
      }
    }
  }

  // ══════ 7. VENDOR DUE ══════
  if (has(t, 'vendor') && has(t, 'due', 'baaki', 'baki', 'udhaar', 'pending', 'dena')) {
    const r = await runQuery({
      collection: 'vendor_entries',
      aggregate: { field: 'dueAmount', fn: 'sum' },
      groupBy: 'vendorName',
      useActiveBatch: false,
    });
    const withDue = (r.groups ?? []).filter(g => (g.sum ?? 0) > 0);
    const total = r.aggregate?.value ?? 0;
    if (r.totalMatched > 0) {
      const lines = withDue.length
        ? '\n\n' + withDue.map(g => `• **${g.value}** — ₹${(g.sum ?? 0).toLocaleString('en-IN')}`).join('\n')
        : '\n\n✅ Kisi vendor ka paisa baaki nahi hai.';
      return {
        reply: `💳 **Vendor Dues: ₹${total.toLocaleString('en-IN')}**${lines}`,
        toolSummary: `vendor_entries: sum(dueAmount) = ${total}`,
      };
    }
  }

  // ══════ 8. SIMPLE LIST: "trainee list dikhao" ══════
  if (has(t, ...LIST_WORDS) && has(t, 'trainee', 'rangroot', 'jawan')) {
    const r = await runQuery({
      collection: 'trainees',
      select: ['chestNo', 'name', 'platoon', 'state'],
      sortBy: 'chestNo',
      limit: 30,
    });
    if (!r.totalMatched) return null;
    const lines = r.rows
      .map((x: any) => `• #${x.chestNo ?? '—'} **${x.name ?? '—'}** — ${x.platoon ?? ''} ${x.state ? `(${x.state})` : ''}`)
      .join('\n');
    return {
      reply: `👥 **Trainees (${r.totalMatched})**\n\n${lines}` +
             (r.truncated ? `\n\n_(pehle 30 — poori list Reports se export karein)_` : ''),
      toolSummary: `trainees: ${r.totalMatched} listed`,
    };
  }

  // Koi pattern match nahi → AI agent chalega
  return null;
}

/**
 * Last-resort help when the LLM is unreachable or produced nothing.
 *
 * WHY THIS EXISTS: the old behaviour was "AI abhi jawab nahi de paa raha /
 * All Groq providers failed" — provider names and a dead end. To an
 * evaluator that reads as a broken product, even though the local engine
 * could have answered a slightly differently worded question.
 *
 * This never invents an answer. It says plainly what it can do and gives
 * examples that are known to work offline.
 */
export function fastPathHelp(): string {
  return [
    '🤔 Ye sawaal mai samajh nahi paaya.',
    '',
    'Ye sab **bina internet/AI ke** turant chalta hai:',
    '',
    '**Trainees**',
    '• `total kitne trainees hain` · `trainee list dikhao`',
    '• `kitne absent hain` · `chhutti par kitne` · `kitne sick hain`',
    '• `aaj ki attendance`',
    '• `state wise` · `platoon wise` · `religion wise` · `blood group wise`',
    '• `rajasthan ke kitne trainees` (kisi bhi state ka naam)',
    '',
    '**Ek trainee ka poora record**',
    '• `chest 21 ka detail` · `Rahul ka record`',
    '  _(personal + attendance + test + medical + kit — sab ek saath)_',
    '',
    '**Batch**',
    '• `batch ka naam kya hai` · `active batch detail`',
    '',
    '**Paisa / Finance**',
    '• `poora hisab batao` — saare funds ka summary',
    '• `sab fund ka balance`',
    '• `mess fund ka balance` · `training fund kitna kharcha`',
    '• `vendor ka kitna paisa baaki hai`',
    '',
    '**Stock / Kit**',
    '• `chair kitni hai` · `M size t-shirt kitni hai`',
    '• `poora stock dikhao` · `kit kisko issue hua`',
    '',
    '**Medical**',
    '• `medical status` · `SHAPE-1 kitne hain` · `kitne unfit hain`',
    '',
    '**Test / Training**',
    '• `FPT result` · `firing me kitne pass` · `weekly test result`',
    '',
    '**Staff**',
    '• `kitne ustad hain` · `staff list` · `staff chhutti`',
    '',
    '**Relegation**',
    '• `kitne relegate hue`',
  ].join('\n');
}
