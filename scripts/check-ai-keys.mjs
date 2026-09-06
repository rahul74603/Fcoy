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

const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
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

  try {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key.trim()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [{ role: 'user', content: 'reply with the single word: ok' }],
        max_tokens: 5,
      }),
    });
    const body = await r.text();
    if (r.ok) {
      anyGroq = true;
      let reply = '';
      try { reply = JSON.parse(body)?.choices?.[0]?.message?.content?.trim() ?? ''; } catch { /* ignore */ }
      return ok(`${label}  ${mask(key.trim())}  → model replied "${reply || '(empty)'}"`);
    }
    if (r.status === 401) return bad(`${label}  ${mask(key.trim())}  → 401 INVALID KEY (revoked or mistyped)`);
    if (r.status === 429) { anyGroq = true; return warn(`RATE LIMITED  ${label}  ${mask(key.trim())}  → 429 (key is VALID, quota hit)`); }
    if (r.status === 404) return bad(`${label}  ${mask(key.trim())}  → 404 model "${GROQ_MODEL}" not available to this key`);
    return bad(`${label}  ${mask(key.trim())}  → HTTP ${r.status}: ${body.slice(0, 140)}`);
  } catch (e) {
    return bad(`${label}  → network error: ${String(e.message || e).slice(0, 120)}`);
  }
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
