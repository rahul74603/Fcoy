// ═══════════════════════════════════════════════════════════════════════
// AI AGENT PURE-FUNCTION TESTS — no test runner, no Firebase, no network.
// ───────────────────────────────────────────────────────────────────────
// Run from the repo root:
//   node src/features/aiAgent/engine/aiAgent.pure.test.mjs
//
// Covers the pure logic changed in the C5/C7/H14/M9 fix round:
//   dateResolve  — "kal" disambiguation, "next Tuesday" +8, explicit-date
//                  validation, startOfWeek honouring firstDow.
//   entityResolve — extractChestNo (marker required), extractQuantity
//                  (chest number is not a quantity), resolveItem boot
//                  disambiguation, name matching (full-word only).
//   financeData  — recordDateISO handles Firestore Timestamps.
//   redact       — Aadhaar dropped, mobiles masked to last 4.
//   llmProviders — toGeminiTools converts OpenAI schemas to Gemini
//                  functionDeclarations.
//
// HOW IT IMPORTS TYPESCRIPT: plain Node cannot import the repo's
// extensionless TS imports, so — like scripts/security-tests.mjs — each
// module is transpiled with the repo's `typescript` package and its
// relative imports rewritten to absolute .ts paths (which Node 24's
// built-in type stripping can load). The transpiled copies live under
// node_modules/.aiagent-pure-test/ (gitignored) and are rebuilt each run.
// Firebase imports resolve from node_modules but NOTHING here touches
// the network: only pure functions are called; no Firestore call runs.
// ═══════════════════════════════════════════════════════════════════════

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

globalThis.__TEST_ENV = {};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const cacheDir = path.join(root, 'node_modules', '.aiagent-pure-test');
fs.mkdirSync(cacheDir, { recursive: true });

const ts = (await import('typescript')).default;

// Firebase stubs: the pure functions under test never touch Firestore, but
// their modules import firebase/* and src/config/firebase.ts, whose
// getAuth(app) throws auth/invalid-api-key under plain Node (no real
// config). Rewrite every bare firebase/* specifier to these local stubs.
const stubDir = path.join(cacheDir, 'stubs');
fs.mkdirSync(stubDir, { recursive: true });
const stubSrc = {
  app: `export const initializeApp = () => ({}); export const getApps = () => [];`,
  auth: `export const getAuth = () => ({});`,
  firestore: `const fail = () => { throw new Error('firestore stub: no network in pure tests'); };
export const collection = fail; export const doc = fail; export const getDoc = fail;
export const getDocs = fail; export const getFirestore = () => ({}); export const query = fail; export const where = fail;
export const limit = fail; export const addDoc = fail; export const updateDoc = fail;
export const deleteDoc = fail; export const setDoc = fail; export const orderBy = fail;
export const runTransaction = fail; export const serverTimestamp = () => ({ __stub: true });`,
  storage: `export const getStorage = () => ({});`,
  functions: `export const getFunctions = () => ({}); export const connectFunctionsEmulator = () => {};
export const httpsCallable = () => async () => ({ data: {} });`,
};
for (const [name, code] of Object.entries(stubSrc)) {
  fs.writeFileSync(path.join(stubDir, `${name}.mjs`), code);
}
const firebaseStubFor = (spec) => {
  if (spec === 'firebase/app') return pathToFileURL(path.join(stubDir, 'app.mjs')).href;
  if (spec === 'firebase/auth') return pathToFileURL(path.join(stubDir, 'auth.mjs')).href;
  if (spec === 'firebase/firestore') return pathToFileURL(path.join(stubDir, 'firestore.mjs')).href;
  if (spec === 'firebase/storage') return pathToFileURL(path.join(stubDir, 'storage.mjs')).href;
  if (spec === 'firebase/functions') return pathToFileURL(path.join(stubDir, 'functions.mjs')).href;
  return null;
};


/** Transpile one repo TS file (and its repo-relative graph, on demand) and import it.
 * Two phases: (1) transpile the whole relative-import graph into the
 * cache dir, rewriting each relative specifier to the transpiled .mjs
 * copy — plain Node cannot load the originals' extensionless imports;
 * (2) import the entry .mjs. Bare imports (firebase/*) resolve from
 * node_modules, since the cache lives under node_modules/. */
const cachePathFor = (rel) => path.join(cacheDir, rel.replace(/[^a-zA-Z0-9]+/g, '_') + '.mjs');
const transpiled = new Set();
function resolveRel(srcDir, spec) {
  let abs = path.resolve(srcDir, spec);
  if (fs.existsSync(abs + '.ts')) return { abs: abs + '.ts', rel: path.relative(root, abs + '.ts') };
  if (fs.existsSync(abs + '.tsx')) return { abs: abs + '.tsx', rel: path.relative(root, abs + '.tsx') };
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    for (const idx of ['index.ts', 'index.tsx']) {
      if (fs.existsSync(path.join(abs, idx))) {
        return { abs: path.join(abs, idx), rel: path.relative(root, path.join(abs, idx)) };
      }
    }
  }
  return null;
}
function transpileGraph(rel) {
  if (transpiled.has(rel)) return;
  transpiled.add(rel);
  const srcPath = path.join(root, rel);
  const src = fs.readFileSync(srcPath, 'utf8');
  const js = ts.transpileModule(src, {
    compilerOptions: { module: 'ESNext', target: 'ES2020' },
  }).outputText;
  const srcDir = path.dirname(srcPath);
  const withEnv = js.replace(/import\.meta\.env/g, '(globalThis.__TEST_ENV ?? {})');
  const rewritten = withEnv.replace(
    /from\s+['"]([^'"]+)['"]/g,
    (_m, spec) => {
      if (spec.startsWith('firebase/')) {
        const stub = firebaseStubFor(spec);
        if (stub) return `from ${JSON.stringify(stub)}`;
        return _m;
      }
      if (!spec.startsWith('.')) return _m;
      const target = resolveRel(srcDir, spec);
      if (!target) return _m;
      transpileGraph(target.rel);
      return `from ${JSON.stringify(pathToFileURL(cachePathFor(target.rel)).href)}`;
    },
  );
  const outPath = cachePathFor(rel);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rewritten);
}
async function importTs(rel) {
  transpileGraph(rel);
  return import(pathToFileURL(cachePathFor(rel)).href);
}

const dateResolve = await importTs('src/features/aiAgent/engine/dateResolve.ts');
const entityResolve = await importTs('src/features/aiAgent/engine/entityResolve.ts');
const financeData = await importTs('src/features/aiAgent/engine/financeData.ts');
const redact = await importTs('src/features/aiAgent/engine/redact.ts');
const llmProviders = await importTs('src/features/aiAgent/engine/llmProviders.ts');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${String(e?.message ?? e)}`);
    process.exitCode = 1;
  }
}

// Monday 2026-11-30 is a Monday (verify, don't assume the weekday).
const MON = new Date(2026, 10, 30);
assert.equal(MON.getDay(), 1, 'test fixture: 2026-11-30 must be a Monday');

console.log('■ dateResolve — "kal" disambiguation (documented rule)');
check('"kal" + past tense → yesterday', () => {
  assert.equal(dateResolve.resolveDatePhrase('kal kitne absent the', MON)?.dateISO, '2026-11-29');
  assert.equal(dateResolve.resolveDatePhrase('kal chhutti thi', MON)?.relative, 'yesterday');
});
check('"kal" + schedule/future context → tomorrow', () => {
  assert.equal(dateResolve.resolveDatePhrase('kal ka schedule', MON)?.dateISO, '2026-12-01');
  assert.equal(dateResolve.resolveDatePhrase('kal training hoga', MON)?.relative, 'tomorrow');
});
check('bare "kal" (no cue) → null, caller must ask', () => {
  assert.equal(dateResolve.resolveDatePhrase('kal', MON), null);
});
check('"bita kal" still → yesterday', () => {
  assert.equal(dateResolve.resolveDatePhrase('bita kal', MON)?.dateISO, '2026-11-29');
});

console.log('■ dateResolve — weekdays / explicit dates / startOfWeek');
check('"next Tuesday" from Monday → +8 days', () => {
  assert.equal(dateResolve.resolveDatePhrase('next Tuesday', MON)?.dateISO, '2026-12-08');
});
check('"next Monday" from Monday → +7 days', () => {
  assert.equal(dateResolve.resolveDatePhrase('next Monday', MON)?.dateISO, '2026-12-07');
});
check('plain "Tuesday" from Monday → +1 day', () => {
  assert.equal(dateResolve.resolveDatePhrase('Tuesday', MON)?.dateISO, '2026-12-01');
});
check('explicit date "32 Sep" rejected (no rollover to Oct 2)', () => {
  assert.equal(dateResolve.resolveDatePhrase('32 Sep', MON), null);
  assert.equal(dateResolve.resolveDatePhrase('2026-09-32', MON), null);
  assert.equal(dateResolve.resolveDatePhrase('31 Feb', MON), null);
});
check('explicit date "15 Sep" accepted', () => {
  assert.equal(dateResolve.resolveDatePhrase('15 Sep', MON)?.dateISO, '2026-09-15');
});
check('startOfWeek honours firstDow (Mon start vs Sun start)', () => {
  // Wed 2026-12-02: Monday-start week begins 2026-11-30, Sunday-start begins 2026-11-29.
  const wed = new Date(2026, 11, 2);
  assert.equal(dateResolve.startOfWeek(wed, 1).toISOString().slice(0, 10), '2026-11-30');
  assert.equal(dateResolve.startOfWeek(wed, 0).toISOString().slice(0, 10), '2026-11-29');
});
check('"this week" is Mon–Sun', () => {
  const r = dateResolve.resolveDatePhrase('this week', MON);
  assert.equal(r?.fromISO, '2026-11-30');
  assert.equal(r?.toISO, '2026-12-06');
});

console.log('■ entityResolve — chest numbers / quantities / items / names');
check('extractChestNo needs a marker; bare numbers are NOT chest numbers', () => {
  assert.equal(entityResolve.extractChestNo('chest 23'), '23');
  assert.equal(entityResolve.extractChestNo('#23'), '23');
  assert.equal(entityResolve.extractChestNo('chest no 45'), '45');
  assert.equal(entityResolve.extractChestNo('23'), null);
  assert.equal(entityResolve.extractChestNo('order 23'), null);
  assert.equal(entityResolve.extractChestNo('23 trainees'), null);
});
check('extractQuantity never treats a chest number as a quantity', () => {
  assert.equal(entityResolve.extractQuantity('10 trainees'), 10);
  assert.equal(entityResolve.extractQuantity('5 boot'), 5);
  assert.equal(entityResolve.extractQuantity('chest 23 ko 2 boot do'), 2);
  assert.equal(entityResolve.extractQuantity('chest 23'), null);
  assert.equal(entityResolve.extractQuantity('#23 ko boot do'), null);
});
check('resolveItem "boot" disambiguates by context cue', () => {
  assert.equal(entityResolve.resolveItem('dm boot').status, 'unique');
  assert.equal(entityResolve.resolveItem('dm boot').item?.itemName, 'DM Shoes');
  assert.equal(entityResolve.resolveItem('pt boot').item?.itemName, 'PT Shoes');
  assert.equal(entityResolve.resolveItem('drill boot').item?.itemName, 'DM Shoes');
  assert.equal(entityResolve.resolveItem('ankle boot').item?.itemName, 'Ankle Shoes');
  // No cue at all: still ambiguous (never guess a shoe type).
  assert.equal(entityResolve.resolveItem('boot').status, 'ambiguous');
  assert.equal(entityResolve.resolveItem('t-shirt').item?.itemName, 'PT T-Shirt');
});
check('matchTraineeName needs a full word, not a substring', () => {
  assert.equal(entityResolve.matchTraineeName('Rahul Kumar', 'Rahul'), true);
  assert.equal(entityResolve.matchTraineeName('Rahul Kumar', 'Kumar'), true);
  assert.equal(entityResolve.matchTraineeName('Rahul Kumar', 'Rahul Kumar'), true);
  assert.equal(entityResolve.matchTraineeName('Rahul Kumar', 'Rah'), false);
  assert.equal(entityResolve.matchTraineeName('Ramesh Singh', 'am'), false);
  assert.equal(entityResolve.matchTraineeName('Ramesh Singh', 'Ramesh Singh'), true);
  assert.equal(entityResolve.matchTraineeName('Rahul Kumar', 'Kumar Rahul'), true);
});

console.log('■ financeData — Timestamp-aware dates');
check('recordDateISO handles strings, Timestamps and Dates', () => {
  assert.equal(financeData.recordDateISO({ date: '2026-09-15' }), '2026-09-15');
  assert.equal(
    financeData.recordDateISO({ date: { toDate: () => new Date('2026-09-15T10:00:00Z') } }),
    '2026-09-15',
  );
  assert.equal(
    financeData.recordDateISO({ date: { seconds: 1789564800 } }),
    new Date(1789564800 * 1000).toISOString().slice(0, 10),
  );
  assert.equal(financeData.recordDateISO({ expenseDate: '2026-09-02T00:00:00Z' }), '2026-09-02');
  assert.equal(financeData.recordDateISO({}), '');
});

console.log('■ redact — PII never reaches the LLM');
check('Aadhaar dropped, mobile masked to last 4', () => {
  const out = redact.redactPII({ name: 'Rahul', aadharNo: '123456789012', mobileNo: '9876543210', chestNo: '23' });
  assert.equal(out.aadharNo, undefined);
  assert.equal(out.mobileNo, '******3210');
  assert.equal(out.name, 'Rahul');
  assert.equal(out.chestNo, '23');
  assert.equal(redact.maskPhone('9812345678'), '******5678');
});

console.log('■ llmProviders — Gemini tool adapter');
check('toGeminiTools converts OpenAI schemas to functionDeclarations', () => {
  const tools = [
    { type: 'function', function: { name: 'query_data', description: 'd', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'get_stock', description: 'd2', parameters: { type: 'object', properties: {} } } },
  ];
  const out = llmProviders.toGeminiTools(tools);
  assert.equal(out?.length, 1);
  assert.equal(out[0].functionDeclarations.length, 2);
  assert.equal(out[0].functionDeclarations[0].name, 'query_data');
  assert.equal(out[0].functionDeclarations[0].description, 'd');
  assert.equal('type' in out[0].functionDeclarations[0], false);
  assert.equal(llmProviders.toGeminiTools(undefined), undefined);
  assert.equal(llmProviders.toGeminiTools([]), undefined);
});

console.log(`\n${passed} checks passed${process.exitCode ? ' (WITH FAILURES — see ✗ above)' : ''}.`);
