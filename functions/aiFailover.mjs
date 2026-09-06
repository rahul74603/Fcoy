// ═══════════════════════════════════════════════════════════════════════
// AI PROVIDER FAILOVER — pure, testable logic (no firebase imports)
// ───────────────────────────────────────────────────────────────────────
// Bounded multi-key failover for Groq (OpenAI-compatible) and Gemini.
// Rules:
//   • Each key tried at most once per request — no hammering dead keys.
//   • 429 / 5xx / network error  → retryable → next key.
//   • 401 / 403                  → bad key  → next key (never logged).
//   • Other 4xx                  → non-retryable → stop immediately.
//   • Gemini additionally walks a model ladder: 404/400 → next model.
// Secret values are NEVER logged or returned in errors.
// ═══════════════════════════════════════════════════════════════════════

/** Classify an HTTP status into the failover decision. */
export function classifyGroqStatus(status) {
  if (status === 429 || status >= 500) return 'retryable';
  if (status === 401 || status === 403) return 'bad-key';
  return 'fatal';
}

/**
 * Run one Groq chat completion across all keys, bounded.
 * `callOnce(key, body)` performs the HTTP POST and returns the provider JSON,
 * throwing an Error with `.status` and optional `.retryable` on failure.
 * Returns { ok, data, attempts } or { ok:false, attempts, lastStatus }.
 */
export async function runGroqFailover(keys, body, callOnce) {
  const attempts = [];
  let lastErr = null;
  for (let i = 0; i < keys.length; i += 1) {
    try {
      const data = await callOnce(keys[i], body);
      attempts.push({ keyIndex: i, result: 'ok' });
      return { ok: true, data, attempts };
    } catch (err) {
      lastErr = err;
      const kind = err?.retryable
        ? 'retryable'
        : classifyGroqStatus(err?.status);
      attempts.push({ keyIndex: i, result: kind, status: err?.status ?? null });
      // bad-key (401/403) → try the next key; fatal 4xx → stop.
      if (kind === 'fatal') break;
    }
  }
  return { ok: false, attempts, lastStatus: lastErr?.status ?? null };
}

/** Gemini model ladder (pinned first, then fallbacks). */
/**
 * Groq retires model names without notice. A pinned name that 404s used to
 * kill the whole request even though the KEY was perfectly valid — exactly
 * what the key checker found: three good keys, all reporting
 * 404 "llama-3.3-70b-versatile not available".
 *
 * Gemini already walked a ladder on 404; Groq did not. It does now.
 * Order: caller's pick first, then current production models, then the
 * small/fast ones that survive longest.
 */
export function groqModelLadder(preferred) {
  return [
    preferred,
    // VERIFIED LIVE by scripts/check-ai-keys.mjs against all three keys.
    // Put the known-good model FIRST: llama-3.3-70b-versatile and
    // llama-3.1-8b-instant are RETIRED and 404 on every key, so keeping them
    // ahead burned two round trips on every single call before reaching a
    // working model. On a 6-iteration tool loop that is 12 wasted requests.
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    // Kept below as future fallbacks in case Groq brings them back.
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct',
    'qwen/qwen3-32b',
    'moonshotai/kimi-k2-instruct',
    'gemma2-9b-it',
  ].filter((v, i, a) => v && a.indexOf(v) === i);
}

export function geminiModelLadder(preferred) {
  return [preferred, 'gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']
    .filter((v, i, a) => v && a.indexOf(v) === i);
}

/**
 * Walk models × keys for Gemini. `callOnce(model, key)` returns parsed JSON
 * or throws an Error with `.status`. 429 → next key; 404/400 → next model;
 * other non-ok → next key. Bounded: models.length × keys.length attempts max.
 */
export async function runGeminiFailover(models, keys, callOnce) {
  const attempts = [];
  let lastErr = null;
  for (const model of models) {
    let modelBroken = false;
    for (let ki = 0; ki < keys.length; ki += 1) {
      try {
        const data = await callOnce(model, keys[ki]);
        attempts.push({ model, keyIndex: ki, result: 'ok' });
        return { ok: true, data, attempts };
      } catch (err) {
        lastErr = err;
        const status = err?.status ?? 0;
        if (status === 404 || status === 400) {
          attempts.push({ model, keyIndex: ki, result: 'bad-model', status });
          modelBroken = true;
          break; // next model (key is fine, model is wrong/retired)
        }
        attempts.push({
          model, keyIndex: ki,
          result: status === 429 || status >= 500 ? 'retryable' : 'error',
          status,
        });
      }
    }
    if (modelBroken) continue;
  }
  return { ok: false, attempts, lastStatus: lastErr?.status ?? null };
}

/**
 * Walk models × keys for Groq. `callOnce(model, key)` returns parsed JSON or
 * throws an Error with `.status`. 404/400 (model gone) → next MODEL;
 * 429/5xx/network → next KEY. Bounded at models.length × keys.length.
 */
export async function runGroqModelFailover(models, keys, callOnce) {
  const attempts = [];
  let lastErr = null;
  for (const model of models) {
    let modelBroken = false;
    for (let ki = 0; ki < keys.length; ki += 1) {
      try {
        const data = await callOnce(model, keys[ki]);
        attempts.push({ model, keyIndex: ki, result: 'ok' });
        return { ok: true, data, attempts };
      } catch (err) {
        lastErr = err;
        const status = err?.status;
        attempts.push({ model, keyIndex: ki, status: status ?? 'err' });
        // The model itself is unavailable — no other key will help.
        if (status === 404 || status === 400) { modelBroken = true; break; }
        // 429/5xx/network: this key is exhausted, try the next one.
      }
    }
    if (modelBroken) continue;
  }
  return { ok: false, attempts, error: lastErr };
}
