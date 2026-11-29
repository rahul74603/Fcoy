# FCOY ERP — SECURITY AUDIT

> **⚠️ CORRECTION NOTE — 2026-11-29 audit:** several claims in this file were
> wrong and are corrected below: `firestore.rules` is 749 lines (not 629),
> `storage.rules` is 71 lines (not 80), `isDeveloperEmail()` /
> `developer@acoy.com` do not exist anywhere in the code (zero grep hits in
> rules, Storage rules and `functions/index.js`), `isActive()` is FALSE when
> the user doc is missing, and there is no rule at all for `devTools`.

## FIRESTORE RULES (749 lines)

### Helper Functions

| Function | Definition | Notes |
|----------|-----------|-------|
| `signedIn()` | `request.auth != null` | |
| `userDoc()` | `get(users/{uid}).data` | Graceful if doc missing |
| `role()` | `userDoc().role` | Returns `''` (empty string) if no user doc — not `undefined` (corrected 2026-11-29) |
| `isCC()` | `role() == 'Company Commander'` (plus `roleKey()` aliases) | Now includes `isActive()` (2026-11-29 fix: a deactivated CC loses write/delete power) |
| `isClerk()` | `role() == 'Clerk'` | Now includes `isActive()` (2026-11-29 fix) |
| `isQM()` | `role() == 'Quarter Master'` | Now includes `isActive()` (2026-11-29 fix) |
| `isUstad()` | `role() == 'Ustad'` | |
| `isSO()` | `role() == 'Senior Officer / Inspector'` | |
| `isStaff()` | role in [CC, Clerk, QM, Ustad, SO] | |
| `isActive()` | `userDocExists() && userDoc().isActive != false` | FALSE if the user doc is missing (corrected 2026-11-29 — the old "true if doc missing" claim was wrong) |
| `canManage()` | `isActive() && (isCC() \|\| isClerk())` | UNCHANGED from original |
| `canFinance()` | `isActive() && (isCC() \|\| isQM())` | UNCHANGED from original |
| `isDeveloper()` | `userDoc().isDeveloper == true` | Requires Firestore doc |
| `canUseDevSandbox()` | `isCC() \|\| isDeveloper()` | Corrected 2026-11-29: there is no `isDeveloperEmail()` / `developer@acoy.com` bypass anywhere in the code (zero grep hits) — the row claiming one has been removed |
| `canReadDevData()` | `!resourceIsDev() \|\| canUseDevSandbox()` | |
| `canWriteDevData()` | `!requestIsDev() \|\| canUseDevSandbox()` | |

### Key Security Properties

| Property | Status |
|----------|--------|
| Default deny | ✅ `match /{document=**} { allow read, write: if false; }` |
| No catch-all authenticated read | ✅ Verified |
| No catch-all authenticated write | ✅ Verified |
| Protected user fields | ✅ role, isDeveloper, isActive, assignedBatchIds, customerId |
| Leave approval CC-only | ✅ status/approvedBy/rejectionReason/approvalDate locked |
| SO batch-scoped | ✅ `assignedBatchIds` check |
| Inspection immutability | ✅ batchId/createdBy/inspectorId locked |
| Finding lifecycle | ✅ open→in_progress→submitted→closed/rework, no regression |
| Dev data isolation | ✅ `isDevData` tag, invisible to non-dev users |
| First-run bootstrap | ✅ Closed after `config/firstRun` exists |

### Developer Access Summary

| Collection | Developer Can | Normal Users |
|-----------|--------------|-------------|
| `users` | Read, create own, update own | Read (isStaff), create (CC/firstRun), update (CC/self) |
| `devTools` | Nothing — no rule exists, so default-deny applies to everyone including the developer (corrected 2026-11-29; audit H12) | Denied |
| All other collections | Via `canManage()`/`canFinance()` (CC role in profile) | Standard role-based |

## STORAGE RULES (71 lines)

| Path | Read | Write | Delete | Size | Type |
|------|------|-------|--------|------|------|
| `documents/**` | isActive | (CC/Clerk/QM) AND validDocUpload | CC | <10MB | image/* OR PDF |
| `trainees/**` | isActive | (CC/Clerk/QM) AND <15MB AND image/* | CC | <15MB | image/* |
| `bills/**` | isActive | (CC/QM) AND validDocUpload | CC | <10MB | image/* OR PDF |
| `/**` (default) | DENIED | DENIED | DENIED | — | — |

> Corrected 2026-11-29: there is no `devEmail` / `developer@acoy.com` bypass
> in `storage.rules` — the "OR devEmail" entries in the old table were
> invented. All reads are `isActive()` (any active user, incl. Trainee).

### PDF Size Fix
Original had operator precedence bug: PDFs had NO size limit. Fixed with parentheses on 2026-11-29 in this audit round (`storage.rules`, `validDocUpload()` now `size < 10MB && (image/* || pdf)`). Verified statically only — emulator tests could not run here (no Java/firebase-tools).

## CLOUD FUNCTIONS AUTHORIZATION

| Function | Auth Check | Developer Bypass |
|----------|-----------|-----------------|
| `assertAiAuthorized()` | Firestore profile `users/{uid}` role === 'Company Commander', account not deactivated | None — no email bypass exists (corrected 2026-11-29) |
| `assertCallerIsCommander()` | Firestore profile role === 'Company Commander' | None — no email bypass exists (corrected 2026-11-29) |

### Identity Source
Both checks read the caller's Firestore profile server-side (`users/{uid}`
via the Admin SDK) and compare its `role` field. There is no
`request.auth.token.email` / `developer@acoy.com` bypass in
`functions/index.js` (zero grep hits — corrected 2026-11-29).

## CROSS-COMPANY ISOLATION
Each company = separate Firebase project. No shared database. No cross-company data access possible — **except inside the master project** (`training-command-erp`): it co-hosts the owner console, all `customers` / `companyBridges` (incl. bridge credentials) and live F-Coy data, and any CC in the master project can read those bridge records (audit H2, corrected 2026-11-29).
