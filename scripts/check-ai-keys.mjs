#!/usr/bin/env node
// ═══════════════════════════════════════════════════════════════════════
// AI KEY CHECKER
// ───────────────────────────────────────────────────────────────────────
// Stop guessing which key works. This calls the SAME endpoints the Cloud
// Functions call and reports, per key: WORKS / BAD KEY / RATE LIMITED /
// NOT SET. It never prints a key — only a masked prefix.
//
// USAGE (PowerShell, from the repo root):
//
//   # pull every secret out of Secret Manager into this shell, then test
//   $env:GROQ_API_KEY   = (firebase functions:secrets:access GROQ_API_KEY)
//   $env:GROQ_API_KEY_2 = (firebase functions:secrets:access GROQ_API_KEY_2)
//   $env:GROQ_API_KEY_3 = (firebase functions:secrets:access GROQ_API_KEY_3)
//   $env:GEMINI_API_KEY   = (firebase functions:secrets:access GEMINI_API_KEY)
//   $env:GEMINI_API_KEY_2 = (firebase functions:secrets:access GEMINI_API_KEY_2)
//   node scripts/check-ai-keys.mjs
//
// Any key you leave unset is simply reported as NOT SET.
// ═══════════════════════════════════════════════════════════════════════

// Same ladder as functions/aiFailover.mjs groqModelLadder(). A retired model
// must not be reported as a bad key — that is what happened the first time.
const GROQ_MODELS = [
  process.env.GROQ_MODEL,
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3-32b',
  'gemma2-9b-it',
].filter((v, i, a) => v && a.indexOf(v) === i);
// The function tries a ladder; check the same first rungs.
const GEMINI_MODELS = ['gemini-flash-latest', 'gemini-2.0-flash', 'gemini-1.5-flash'];

// Same placeholder set as functions/index.js — these mean "not configured".
const PLACEHOLDERS = new Set(['unused', 'disabled', 'none', 'placeholder', 'not-set', 'notset', 'x', '-']);

const mask = (k) => (k.length <= 10 ? '***' : `${k.slice(0, 6)}…${k.slice(-4)} (${k.length} chars)`);
const isPlaceholder = (k) => PLACEHOLDERS.has(k.trim().toLowerCase());

const GREEN = '\x1b[32m', RED = '\x1b[31m', YEL = '\x1b[33m', DIM = '\x1b[2m', OFF = '\x1b[0m';
const ok = (m) => console.log(`  ${GREEN}✓ WORKS${OFF}        ${m}`);
const bad = (m) => console.log(`  ${RED}✗ FAILED${OFF}       ${m}`);
const warn = (m) => console.log(`  ${YEL}! ${m}${OFF}`);
const skip = (m) => console.log(`  ${DIM}– NOT SET${OFF}      ${m}`);

let anyGroq = false, anyGemini = false;

async function testGroq(label, key) {
  if (!key || !key.trim()) return skip(`${label}`);
  if (isPlaceholder(key)) return warn(`PLACEHOLDER   ${label} = "${key.trim()}" — treated as not configured`);

  const k = key.trim();
  const gone = [];
  for (const model of GROQ_MODELS) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${k}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'reply with the single word: ok' }],
          // Reasoning models (gpt-oss-*) spend tokens thinking BEFORE they
          // emit content. With a tiny budget they return an empty string and
          // look broken when they are fine, so give them real room.
          max_tokens: 256,
        }),
      });
      const body = await r.text();
      if (r.ok) {
        anyGroq = true;
        let reply = '';
        try {
          const m = JSON.parse(body)?.choices?.[0]?.message ?? {};
          reply = (m.content || m.reasoning || '').trim();
        } catch { /* ignore */ }
        const note = gone.length ? `  ${DIM}(retired: ${gone.join(', ')})${OFF}` : '';
        return ok(`${label}  ${mask(k)}  → ${model} replied "${reply || '(empty)'}"${note}`);
      }
      if (r.status === 401 || r.status === 403) return bad(`${label}  ${mask(k)}  → ${r.status} INVALID KEY`);
      if (r.status === 429) { anyGroq = true; return warn(`RATE LIMITED  ${label}  ${mask(k)}  → 429 on ${model} (key VALID, quota hit)`); }
      if (r.status === 404 || r.status === 400) { gone.push(model); continue; }
      return bad(`${label}  ${mask(k)}  → HTTP ${r.status}: ${body.slice(0, 140)}`);
    } catch (e) {
      return bad(`${label}  → network error: ${String(e.message || e).slice(0, 120)}`);
    }
  }
  return bad(`${label}  ${mask(k)}  → key looks fine but NO model accepted it (all retired?): ${gone.join(', ')}`);
}

async function testGemini(label, key) {
  if (!key || !key.trim()) return skip(`${label}`);
  if (isPlaceholder(key)) return warn(`PLACEHOLDER   ${label} = "${key.trim()}" — treated as not configured`);

  const k = key.trim();
  const attempts = [];

  for (const model of GEMINI_MODELS) {
    // The function passes the key as a query param; try that first.
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(k)}`;
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'reply with the single word: ok' }] }] }),
      });
      const body = await r.text();
      if (r.ok) {
        anyGemini = true;
        let reply = '';
        try {
          reply = JSON.parse(body)?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? '';
        } catch { /* ignore */ }
        return ok(`${label}  ${mask(k)}  → ${model} replied "${reply || '(empty)'}"`);
      }
      if (r.status === 429) { anyGemini = true; return warn(`RATE LIMITED  ${label}  ${mask(k)}  → 429 on ${model} (key VALID, quota hit)`); }
      attempts.push(`${model}: ${r.status}`);
      // 404 usually means "this model name is not available" — try the next rung.
      if (r.status !== 404) {
        // Header auth is what newer Google credentials expect; try once.
        const r2 = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': k },
            body: JSON.stringify({ contents: [{ parts: [{ text: 'ok' }] }] }),
          },
        );
        if (r2.ok) {
          anyGemini = true;
          return warn(`HEADER-AUTH   ${label}  ${mask(k)}  → works with x-goog-api-key on ${model}, but NOT with ?key= (which is what the function uses)`);
        }
        attempts.push(`${model}+hdr: ${r2.status}`);
        const b2 = await r2.text();
        if (r2.status === 400 || r2.status === 401 || r2.status === 403) {
          return bad(`${label}  ${mask(k)}  → ${r2.status}: ${b2.slice(0, 160)}`);
        }
      }
    } catch (e) {
      attempts.push(`${model}: ${String(e.message || e).slice(0, 60)}`);
    }
  }
  return bad(`${label}  ${mask(k)}  → no model accepted it [${attempts.join(' | ')}]`);
}

console.log('\n═══ GROQ ═══');
await testGroq('GROQ_API_KEY  ', process.env.GROQ_API_KEY);
await testGroq('GROQ_API_KEY_2', process.env.GROQ_API_KEY_2);
await testGroq('GROQ_API_KEY_3', process.env.GROQ_API_KEY_3);

console.log('\n═══ GEMINI ═══');
await testGemini('GEMINI_API_KEY  ', process.env.GEMINI_API_KEY);
await testGemini('GEMINI_API_KEY_2', process.env.GEMINI_API_KEY_2);

console.log('\n═══ VERDICT ═══');
if (anyGroq) console.log(`  ${GREEN}Groq: at least one usable key.${OFF}`);
else console.log(`  ${RED}Groq: NO usable key — aiGroq will answer "not configured".${OFF}`);
if (anyGemini) console.log(`  ${GREEN}Gemini: at least one usable key.${OFF}`);
else console.log(`  ${RED}Gemini: NO usable key — the Gemini fallback cannot run.${OFF}`);

if (anyGroq || anyGemini) {
  console.log(`\n  A working key here still needs the function deployed with it:`);
  console.log(`    firebase deploy --only functions:aiGroq,functions:aiGemini`);
} else {
  console.log(`\n  Fix the keys first, then deploy. The offline engine keeps working meanwhile.`);
}
console.log('');
