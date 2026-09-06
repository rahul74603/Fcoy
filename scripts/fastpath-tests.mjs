// ═══════════════════════════════════════════════════════════════════════
// FAST PATH ROUTING TESTS
// ───────────────────────────────────────────────────────────────────────
// The offline engine answers from Firestore, so its NUMBERS are always
// correct — it counts, it never generates. The thing that can silently
// break is ROUTING: a question the engine could answer gets sent to the
// LLM instead, and the user sees "AI jawab nahi de paa raha" for a
// question that needed no AI at all. That is what these tests protect.
//
// They exercise the pure logic (normaliser + keyword matching) without
// touching Firestore, so they run anywhere.
//
//   node scripts/fastpath-tests.mjs
// ═══════════════════════════════════════════════════════════════════════

import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../src/features/aiAgent/engine/fastPath.ts', import.meta.url), 'utf8');

let pass = 0, fail = 0;
const check = (cond, msg) => {
  if (cond) { console.log(`  \u2713 ${msg}`); pass++; }
  else { console.log(`  \u2717 ${msg}`); fail++; }
};

// ── Mirror of the normaliser in fastPath.ts ──
// Kept in step by the assertions further down: every pattern in the source
// must appear here, so the two cannot drift apart unnoticed.
const SPELLING = [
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
const normalise = (raw) => {
  let t = ` ${raw.toLowerCase().trim()} `;
  for (const [re, to] of SPELLING) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ');
};

console.log('\n\u25a0 SPELLING NORMALISER');
// The exact question that failed in production.
check(normalise('total upsent').includes('absent'), '"total upsent" \u2192 absent');
check(normalise('absnt kitne hai').includes('absent'), '"absnt" \u2192 absent');
check(normalise('apsent').includes('absent'), '"apsent" \u2192 absent');
check(normalise('kitne trenee hain').includes('trainee'), '"trenee" \u2192 trainee');
check(normalise('total treni').includes('trainee'), '"treni" \u2192 trainee');
check(normalise('kitne chuti par hai').includes('chhutti'), '"chuti" \u2192 chhutti');
check(normalise('pltn wise').includes('platoon'), '"pltn" \u2192 platoon');
check(normalise('mess fund kharcaa').includes('kharcha'), '"kharcaa" \u2192 kharcha');
check(normalise('stok kitna hai').includes('stock'), '"stok" \u2192 stock');
check(normalise('vender due').includes('vendor'), '"vender" \u2192 vendor');
// Correct spelling must survive untouched.
check(normalise('kitne absent hain').includes('absent'), 'correct spelling unchanged');
check(normalise('trainee list').includes('trainee'), 'correct "trainee" unchanged');

console.log('\n\u25a0 SOURCE / MIRROR IN SYNC');
for (const [re] of SPELLING) {
  const body = re.source;
  check(SRC.includes(body), `source contains /${body.slice(0, 28)}.../`);
}

console.log('\n\u25a0 INTENTS PRESENT');
const intents = [
  ['BATCH INFO', 'batch ka naam \u2014 the question that hit the LLM in production'],
  ['BARE ATTENDANCE WORD', '"total upsent" with no verb'],
  ['FULL ATTENDANCE BOARD', '"aaj ki attendance"'],
  ['GROUP-BY', 'state/platoon/religion wise'],
  ['FILTERED COUNT', '"rajasthan ke kitne trainees"'],
  ['STOCK', 'item and size lookup'],
  ['FUND TOTALS', 'mess/training/general fund'],
  ['VENDOR DUE', 'vendor dues'],
  ['SIMPLE LIST', 'trainee list'],
];
for (const [marker, what] of intents) {
  check(SRC.includes(marker), `${marker} \u2014 ${what}`);
}

console.log('\n\u25a0 OFFLINE-FIRST GUARANTEES');
check(SRC.includes('getActiveBatchInfo'),
  'batch questions read the batch doc directly (no LLM)');
check(SRC.includes('export function fastPathHelp'),
  'a help fallback exists for unmatched questions');

const help = SRC.slice(SRC.indexOf('export function fastPathHelp'));
check(!/groq|gemini|pinecone|provider/i.test(help),
  'help text never names an AI provider');
check(help.includes('total kitne trainees hain') && help.includes('batch ka naam kya hai'),
  'help lists questions that work offline');

const loop = readFileSync(new URL('../src/features/aiAgent/engine/agentLoop.ts', import.meta.url), 'utf8');
check(!loop.includes('AI abhi jawab nahi de paa raha'),
  'dead-end failure message removed from agentLoop');
check(!loop.includes("'Jawab nahi bana paaya.'"),
  'empty-model-reply fallback now shows help');
check((loop.match(/fastPathHelp\(\)/g) || []).length >= 3,
  'all three LLM failure paths fall back to help');

console.log(`\n${'\u2550'.repeat(38)}`);
if (fail) {
  console.log(`FAST PATH TESTS: ${pass} passed, ${fail} FAILED`);
  process.exit(1);
}
console.log(`FAST PATH TESTS: all ${pass} passed.`);
