#!/usr/bin/env node
// Shim — the migration script moved to functions/migrate-base64-to-storage.mjs
// (2026-11-29, audit M10). firebase-admin is a functions/ dependency only,
// so the script could not run from the repo root (ERR_MODULE_NOT_FOUND).
// This shim keeps the old path working; prefer running the functions/ copy:
//   node functions/migrate-base64-to-storage.mjs --dry-run
await import('../functions/migrate-base64-to-storage.mjs');
