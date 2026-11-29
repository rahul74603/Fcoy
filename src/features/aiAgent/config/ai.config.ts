// ═══════════════════════════════════════════════════════════════════════
// AI CONFIG
// ───────────────────────────────────────────────────────────────────────
// SECURITY NOTE
// ─────────────
// Anything prefixed with VITE_ is INLINED INTO THE BROWSER BUNDLE at build
// time and is visible to anyone who opens the deployed site. Secret cloud AI
// keys (Groq / Gemini / Pinecone) must therefore NOT be shipped as VITE_
// vars in production.
//
// Two safe modes:
//   1. (RECOMMENDED) AI proxy backend: set VITE_AI_PROXY_URL to the URL of a
//      small Cloud Function / server that holds the real keys and forwards
//      requests. The browser sends NO secret key.
//   2. Local ERP only: leave all cloud keys UNSET. The built-in local
//      command engine (fastPath) still answers ERP queries without any key.
//
// VITE_GROQ_API_KEY / VITE_GEMINI_API_KEY / VITE_PINECONE_API_KEY remain
// supported ONLY for local development / self-hosted single-owner setups
// where the operator accepts that the key ships in their own bundle. They
// are intentionally treated as opt-in and are never required.
// ═══════════════════════════════════════════════════════════════════════

const envList = (base: string, count = 5): string[] => {
  const values: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    const key = i === 1 ? base : `${base}_${i}`;
    const value = import.meta.env[key];
    if (value) values.push(String(value));
  }
  return values;
};

export const AI_CONFIG = {
  // Optional REST-style proxy URL (alternative deployment). The PRIMARY
  // production path is Firebase Callable Functions (see aiBackend.client.ts),
  // which keep keys server-side and enforce auth + role.
  proxyUrl: (import.meta.env.VITE_AI_PROXY_URL as string | undefined) || '',

  // ── DEV-ONLY browser keys ─────────────────────────────────────────────
  // These are ONLY ever used when `browserKeysAllowed()` is true — i.e. a
  // local Vite dev server (import.meta.env.DEV) with the explicit opt-in
  // VITE_AI_ALLOW_BROWSER_KEYS=true. In a production build they are never
  // read/used; the deployed Cloud Functions supply the credentials.
  groqKeys: envList('VITE_GROQ_API_KEY'),
  geminiKeys: envList('VITE_GEMINI_API_KEY'),
  // 🔒 Pinecone credentials NEVER live in the client (the index is a secret
  // vector store). RAG always goes through the server callable functions.
  pineconeKey: '',
  pineconeHost: '',
  groqModel: import.meta.env.VITE_GROQ_MODEL || 'llama-3.3-70b-versatile',
  // 'gemini-flash-latest' hamesha current stable flash model par point karta hai.
  // Purane pinned naam (2.0-flash, 2.5-flash-lite) retire ho chuke hain /
  // naye users ko nahi milte — isliye "latest" alias safest hai.
  // agentLoop me fallback ladder bhi hai agar ye bhi na chale.
  geminiModel: import.meta.env.VITE_GEMINI_MODEL || 'gemini-flash-latest',
  enableLocalERP: import.meta.env.VITE_AI_ENABLE_LOCAL_ERP !== 'false',
  enableCache: import.meta.env.VITE_AI_ENABLE_CACHE !== 'false',
  enableGroq: import.meta.env.VITE_AI_ENABLE_GROQ !== 'false',
  enableGemini: import.meta.env.VITE_AI_ENABLE_GEMINI !== 'false',
  enablePinecone: import.meta.env.VITE_AI_ENABLE_PINECONE === 'true',
};

/**
 * Cloud AI is "secret-backed" only when either a proxy is configured or a
 * bundled dev key exists. Pinecone (secret vector DB) is NEVER usable from
 * the browser without a proxy — a bundled Pinecone key would expose the
 * whole index, so it is ignored unless a proxy is set.
 */
export const hasProxy = (): boolean => Boolean(AI_CONFIG.proxyUrl);

// ── Real availability probe (C8) ──────────────────────────────────────
// The old getAIHealth()/hasAnyCloudAI() just returned the enable flags
// (default true), so cloud AI was "available" even with no backend, no
// keys and no deployment — the "no cloud AI" UI could never appear.
// probeCloudAI() checks reality and caches it for 5 minutes:
//   1. Both providers disabled → unavailable.
//   2. Dev browser keys opted in + present → available (no network call).
//   3. Otherwise → one minimal callable probe via aiBackend.client
//      (5s timeout). The callable enforces CC-only auth server-side, so
//      a non-CC user correctly probes as unavailable to them.
export interface CloudAIProbe {
  available: boolean;
  /** 'disabled' | 'dev-keys' | 'backend-ok' | 'backend-ok-gemini-only' |
   *  'not-authorized' | 'not-configured' | 'backend-unreachable' |
   *  'backend-error' | 'unknown' */
  reason: string;
  probedAt: number;
}

const PROBE_TTL_MS = 5 * 60 * 1000;
let probeCache: CloudAIProbe | null = null;

export function getLastCloudAIProbe(): CloudAIProbe | null {
  return probeCache;
}

export async function probeCloudAI(force = false): Promise<CloudAIProbe> {
  if (!force && probeCache && Date.now() - probeCache.probedAt < PROBE_TTL_MS) {
    return probeCache;
  }
  let result: CloudAIProbe;
  if (!AI_CONFIG.enableGroq && !AI_CONFIG.enableGemini) {
    result = { available: false, reason: 'disabled', probedAt: Date.now() };
  } else if (
    import.meta.env.DEV === true &&
    import.meta.env.VITE_AI_ALLOW_BROWSER_KEYS === 'true' &&
    (AI_CONFIG.groqKeys.length > 0 || AI_CONFIG.geminiKeys.length > 0)
  ) {
    // Dev-only browser keys present — cloud AI is reachable directly.
    result = { available: true, reason: 'dev-keys', probedAt: Date.now() };
  } else {
    try {
      // Dynamic import: aiBackend.client imports AI_CONFIG from here, so
      // a static import would be circular.
      const { probeBackendAI } = await import('../api/aiBackend.client');
      const p = await probeBackendAI();
      result = { available: p.available, reason: p.reason, probedAt: Date.now() };
    } catch {
      result = { available: false, reason: 'backend-unreachable', probedAt: Date.now() };
    }
  }
  probeCache = result;
  return result;
}

export const getAIHealth = () => ({
  localERP: AI_CONFIG.enableLocalERP,
  // Enable flags are INTENT, not availability — real availability is the
  // cached probe (null until the first probe runs).
  groq: AI_CONFIG.enableGroq,
  gemini: AI_CONFIG.enableGemini,
  cloudAvailable: probeCache ? probeCache.available : null,
  cloudProbeReason: probeCache ? probeCache.reason : 'unknown',
  probedAt: probeCache ? probeCache.probedAt : null,
  // RAG requires server-side Pinecone (callable functions). A browser key is
  // never accepted.
  pinecone: AI_CONFIG.enablePinecone,
  proxy: hasProxy(),
  groqKeys: AI_CONFIG.groqKeys.length,
  geminiKeys: AI_CONFIG.geminiKeys.length,
});

/**
 * Synchronous best-known answer: the cached probe when one exists,
 * otherwise "available" only in the dev-browser-keys case (keys actually
 * present + opt-in). In production with no probe yet this is false —
 * screens must await probeCloudAI() on mount rather than trusting this.
 */
export const hasAnyCloudAI = () => {
  if (probeCache) return probeCache.available;
  return (
    import.meta.env.DEV === true &&
    import.meta.env.VITE_AI_ALLOW_BROWSER_KEYS === 'true' &&
    (AI_CONFIG.groqKeys.length > 0 || AI_CONFIG.geminiKeys.length > 0)
  );
};
