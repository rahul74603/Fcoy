// ═══════════════════════════════════════════════════════════════════════
// OWNER KEY — SECURE HANDLING
// ───────────────────────────────────────────────────────────────────────
// The owner renewal key authorizes a paid plan extension.
//
// SECURITY MODEL (post C2 fix):
//   • Key entropy: 128 bits from crypto.getRandomValues (16 random bytes),
//     displayed as OWN-XXXX groups (32 hex chars). The old key was 6
//     base-36 chars (~31 bits) from Math.random() — brute-forceable.
//   • Storage: ONLY a salted, iterated hash is stored, in the separate
//     `subscription/ownerKey` document (readable only by an active CC or a
//     developer — see firestore.rules). The hash NEVER lives in
//     `subscription/current` any more.
//   • Hashing: PBKDF2-HMAC-SHA-256, 100,000 iterations, via WebCrypto when
//     available. If WebCrypto PBKDF2 is unavailable (very old browser /
//     non-secure context), the fallback is an honest 100,000-iteration
//     SHA-256 loop — the stored `algo` field says which one was used, and
//     nothing ever claims PBKDF2 when the fallback ran.
//   • NO plaintext fallback: a legacy plaintext `ownerKey` field is NEVER
//     accepted. A legacy single-SHA-256 hash (pre-C2 format, algo absent)
//     is still verifiable so existing deployments keep working, and is
//     re-hashed to PBKDF2 on the next successful server-side renewal.
//   • Verification of a presented key happens SERVER-SIDE (the
//     `manageSubscription` Cloud Function). This module's verifyOwnerKey is
//     kept only for the first-run wizard's local sanity check and for
//     tests — the client never verifies against a hash it read itself as
//     an authorization decision.
// ═══════════════════════════════════════════════════════════════════════

const enc = new TextEncoder();

const toHex = (buf: ArrayBuffer | Uint8Array): string =>
  Array.from(buf instanceof Uint8Array ? buf : new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

const fromHex = (hex: string): Uint8Array => {
  const clean = String(hex ?? '').replace(/[^0-9a-fA-F]/g, '');
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** 128-bit owner key, displayed as OWN-XXXX groups (32 hex chars). */
export function generateOwnerKey(): string {
  const bytes = new Uint8Array(16); // 128 bits
  crypto.getRandomValues(bytes);
  const hex = toHex(bytes).toUpperCase();
  const groups = hex.match(/.{1,4}/g) ?? [];
  return `OWN-${groups.join('-')}`;
}

/** Generate a random salt (16 bytes, hex). */
export function generateSalt(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

export const OWNER_KEY_ITERATIONS = 100_000;
export type OwnerKeyAlgo = 'pbkdf2-sha256-100k' | 'sha256-x100k' | 'sha256-x1';

export interface OwnerKeyHashResult {
  hash: string;
  salt: string;
  algo: OwnerKeyAlgo;
  iterations: number;
}

const pbkdf2Available = (): boolean => {
  try {
    const subtle = globalThis.crypto?.subtle;
    return typeof subtle?.importKey === 'function' && typeof subtle?.deriveBits === 'function';
  } catch {
    return false;
  }
};

async function pbkdf2Hash(key: string, saltHex: string, iterations: number): Promise<string> {
  const salt = fromHex(saltHex);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(key ?? '').trim().toUpperCase()),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    keyMaterial,
    256,
  );
  return toHex(bits);
}

/** Honest fallback: 100,000 sequential SHA-256 rounds (NOT PBKDF2). */
async function sha256LoopHash(key: string, saltHex: string, iterations: number): Promise<string> {
  let buf: Uint8Array = enc.encode(`fcoy-owner:${saltHex}:${String(key ?? '').trim().toUpperCase()}`);
  for (let i = 0; i < iterations; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    buf = new Uint8Array(await crypto.subtle.digest('SHA-256', buf as BufferSource));
  }
  return toHex(buf);
}

/** Legacy pre-C2 format: single SHA-256 of `fcoy-owner:{salt}:{KEY}`. */
async function legacySingleHash(key: string, salt: string): Promise<string> {
  const prefix = enc.encode(`fcoy-owner:${salt}:`);
  const body = enc.encode(String(key ?? '').trim().toUpperCase());
  const data = new Uint8Array(prefix.length + body.length);
  data.set(prefix, 0);
  data.set(body, prefix.length);
  const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
  return toHex(digest);
}

/**
 * Hash an owner key with a fresh salt. Returns the hash + the parameters
 * needed to verify it later (algo is recorded honestly — see header).
 */
export async function hashOwnerKeyDetailed(
  key: string,
  salt: string = generateSalt(),
): Promise<OwnerKeyHashResult> {
  const iterations = OWNER_KEY_ITERATIONS;
  if (pbkdf2Available()) {
    return { hash: await pbkdf2Hash(key, salt, iterations), salt, algo: 'pbkdf2-sha256-100k', iterations };
  }
  return { hash: await sha256LoopHash(key, salt, iterations), salt, algo: 'sha256-x100k', iterations };
}

/** Salted, iterated hash of an owner key (PBKDF2 when available). */
export async function hashOwnerKey(key: string, salt: string): Promise<string> {
  return (await hashOwnerKeyDetailed(key, salt)).hash;
}

export interface StoredOwnerKey {
  ownerKeyHash?: string;
  ownerKeySalt?: string;
  /** 'pbkdf2-sha256-100k' | 'sha256-x100k' | absent (= legacy single SHA-256). */
  ownerKeyAlgo?: string;
  ownerKeyIterations?: number;
  /** Legacy plaintext field — NEVER trusted. Present only to detect it. */
  ownerKey?: string;
}

/**
 * Verify a presented owner key against a stored hash record.
 * Supports the PBKDF2 scheme, the SHA-256-loop fallback scheme, and the
 * legacy single-SHA-256 scheme (algo absent). A legacy PLAINTEXT
 * `ownerKey` field is NEVER accepted — it is not a credential.
 */
export async function verifyOwnerKey(
  presented: string,
  sub: StoredOwnerKey,
): Promise<boolean> {
  const candidate = String(presented ?? '').trim().toUpperCase();
  if (!candidate) return false;
  if (!sub.ownerKeyHash || !sub.ownerKeySalt) return false; // no hash → no access, never plaintext

  const iterations =
    typeof sub.ownerKeyIterations === 'number' && sub.ownerKeyIterations > 0
      ? Math.min(sub.ownerKeyIterations, 500_000)
      : OWNER_KEY_ITERATIONS;
  if (sub.ownerKeyAlgo === 'pbkdf2-sha256-100k') {
    if (!pbkdf2Available()) return false; // fail closed, never guess
    const hash = await pbkdf2Hash(candidate, sub.ownerKeySalt, iterations);
    return hash === sub.ownerKeyHash;
  }
  if (sub.ownerKeyAlgo === 'sha256-x100k') {
    const hash = await sha256LoopHash(candidate, sub.ownerKeySalt, iterations);
    return hash === sub.ownerKeyHash;
  }
  if (!sub.ownerKeyAlgo) {
    // No algo recorded: the hash came either from the current
    // hashOwnerKey (PBKDF2) or from the pre-C2 single-SHA-256 format.
    // Try PBKDF2 first, then the legacy single hash. (Hashes produced by
    // the SHA-256-loop fallback are always stored WITH their algo, so
    // they never take this branch.)
    if (pbkdf2Available()) {
      const hash = await pbkdf2Hash(candidate, sub.ownerKeySalt, iterations);
      if (hash === sub.ownerKeyHash) return true;
    }
    const legacy = await legacySingleHash(candidate, sub.ownerKeySalt);
    return legacy === sub.ownerKeyHash;
  }
  // Unknown algo (e.g. a future scheme): fail closed rather than guessing.
  return false;
}
