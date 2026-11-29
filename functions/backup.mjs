// ═══════════════════════════════════════════════════════════
// AUTOMATIC BACKUP SYSTEM — Firestore → Storage
// ───────────────────────────────────────────────────────────
// BATCH LIFECYCLE BACKUP:
//   1. Batch Create → Backup Start (batch data + trainees)
//   2. Daily 2 AM → Backup all active batches
//   3. Batch Close → Final Backup + mark complete
//   4. New Batch → New backup cycle starts
//
// BSF ka data permanent hai — backup KABHI delete nahi hota
// ═══════════════════════════════════════════════════════════

import { onSchedule } from 'firebase-functions/v2/scheduler';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import * as logger from 'firebase-functions/logger';

// ── Collections to backup per batch ──
// Every collection in firestore.rules that carries a `batchId` field.
// (Previously only 8 were listed — ~25 batch-scoped collections were
// silently never backed up: disciplineRecords, relegations, finalResults,
// training_tests, periodAttendance, …)
const BATCH_COLLECTIONS = [
  'trainees',
  'absentRecords',
  'medicalRecords',
  'fptRecords',
  'weeklyTestRecords',
  'weeklyPrograms',
  'training_schedule',
  'training_tests',
  'batch_progress',
  'issue_records',
  'inspections',
  'findings',
  'disciplineRecords',
  'movementRecords',
  'leaveApplications',
  'periodAttendance',
  'trainingSyllabus',
  'trainingSessions',
  'finalResults',
  'clearanceRecords',
  'joiningRecords',
  'documentVerifications',
  'kitAllocations',
  'traineeAccounts',
  'traineeNotices',
  'traineeUpdates',
  'staff_attendance',
  'staff_leave',
  'staff_duty',
  'deputation_records',
  'relegations',
];

// ── Global collections (not batch-specific) ──
// Every remaining collection in firestore.rules. `batches` itself is here
// (its docs ARE the batch registry); finance/inventory/master-ledger
// collections are all covered.
const GLOBAL_COLLECTIONS = [
  'batches',
  'staff',
  'staff_subjects',
  'subject_master',
  'duty_types',
  'leave_types',
  'ustads',
  'users',
  'config',
  'unitConfig',
  'subscription',
  'subscriptionPlans',
  'subscriptionHistory',
  'customers',
  'customerSubscriptions',
  'companyBridges',
  'vendors',
  'vendor_entries',
  'vendor_payments',
  'bills',
  'mess_fund_expenses',
  'mess_fund_collections',
  'mess_custom_categories',
  'mess_boys',
  'mess_boy_salaries',
  'training_fund_expenses',
  'training_fund_collections',
  'training_fund_recoveries',
  'training_custom_items',
  'general_fund_expenses',
  'general_fund_collections',
  'company_assets_expenses',
  'company_assets_collections',
  'company_assets_custom_items',
  'fund_transfers',
  'collections',
  'expenses',
  'recoveries',
  'item_master',
  'stock_ledgers',
  'auditLogs',
  'activity_logs',
  'staff_activity_logs',
  'devTools',
  'fcm_tokens',
  'notifications',
];

// ── Safety caps: no unbounded .get() anywhere. ──
// Each collection is read in 1,000-doc pages and capped; a truncated
// collection is logged + flagged in the manifest instead of silently
// dropping docs or blowing the 9-minute function timeout.
const BACKUP_PAGE_SIZE = 1000;
const BACKUP_DOC_CAP_PER_COLLECTION = 5000;
const RESTORE_DOC_CAP_PER_COLLECTION = 1000;
const RESTORE_BATCH_SIZE = 400;

/**
 * Paginated collection read. `whereBatchId` filters to one batch when
 * given; `legacyOnly` keeps only docs with NO batchId (legacy docs that
 * predate batch scoping — Firestore cannot query "field missing", so the
 * scan is paginated + capped and filtered in memory).
 * Returns { docs: [{id, data}], truncated: boolean }.
 */
async function fetchCollectionDocs(db, colName, { whereBatchId = null, legacyOnly = false } = {}) {
  const docs = [];
  let truncated = false;
  let lastDoc = null;
  for (;;) {
    let q = db.collection(colName).orderBy('__name__').limit(BACKUP_PAGE_SIZE);
    if (whereBatchId) q = db.collection(colName).where('batchId', '==', whereBatchId).orderBy('__name__').limit(BACKUP_PAGE_SIZE);
    if (lastDoc) q = q.startAfter(lastDoc);
    const snap = await q.get();
    if (snap.empty) break;
    for (const doc of snap.docs) {
      if (legacyOnly) {
        const batchId = doc.data()?.batchId;
        if (batchId !== undefined && batchId !== null && batchId !== '') continue;
      }
      docs.push({ id: doc.id, data: doc.data() });
      if (docs.length >= BACKUP_DOC_CAP_PER_COLLECTION) { truncated = true; break; }
    }
    if (truncated || snap.size < BACKUP_PAGE_SIZE) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  return { docs, truncated };
}

async function saveJson(bucket, filePath, docs, metadata) {
  await bucket.file(filePath).save(JSON.stringify(docs, null, 2), {
    metadata: {
      contentType: 'application/json',
      metadata: { ...metadata, docCount: String(docs.length), permanent: 'true' },
    },
  });
}

// ═══════════════════════════════════════════════════════════
// 1) BATCH CREATE → START BACKUP
// ═══════════════════════════════════════════════════════════
export const onBatchCreated = onDocumentWritten(
  'batches/{batchId}',
  async (event) => {
    const after = event.data?.after?.data();
    const before = event.data?.before?.data();

    // Only trigger on new batch or status change to 'active'
    if (!after) return;
    if (before && before.status === after.status) return; // No status change
    if (after.status !== 'active') return; // Only active batches

    const batchId = event.params.batchId;
    const batchNumber = after.batchNumber || batchId;
    const batchName = after.batchName || '';

    logger.info(`Batch activated: ${batchNumber} (${batchName}) — Starting backup`);

    try {
      await backupBatch(batchId, batchNumber, 'batch_start');
      logger.info(`Batch backup started: ${batchNumber}`);
    } catch (err) {
      logger.error(`Batch backup failed: ${batchNumber}`, { error: String(err) });
    }
  }
);

// ═══════════════════════════════════════════════════════════
// 2) BATCH CLOSE → FINAL BACKUP
// ═══════════════════════════════════════════════════════════
export const onBatchClosed = onDocumentWritten(
  'batches/{batchId}',
  async (event) => {
    const after = event.data?.after?.data();
    const before = event.data?.before?.data();

    // Only trigger on status change to 'completed'
    if (!after) return;
    if (!before || before.status === after.status) return;
    if (after.status !== 'completed') return;

    const batchId = event.params.batchId;
    const batchNumber = after.batchNumber || batchId;
    const batchName = after.batchName || '';

    logger.info(`Batch completed: ${batchNumber} (${batchName}) — Final backup`);

    try {
      await backupBatch(batchId, batchNumber, 'batch_final');
      logger.info(`Batch final backup done: ${batchNumber}`);
    } catch (err) {
      logger.error(`Batch final backup failed: ${batchNumber}`, { error: String(err) });
    }
  }
);

// ═══════════════════════════════════════════════════════════
// 3) DAILY BACKUP — ALL ACTIVE BATCHES + GLOBAL DATA
// ═══════════════════════════════════════════════════════════
export const scheduledBackup = onSchedule(
  {
    schedule: '0 2 * * *', // 2 AM daily
    timeZone: 'Asia/Kolkata',
    timeoutSeconds: 540,   // 9 minutes max
    memory: '1GiB',
  },
  async (event) => {
    const db = getFirestore();
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    logger.info(`Daily backup started: ${timestamp}`);

    // 1. Backup all active batches
    try {
      const batchesSnap = await db.collection('batches')
        .where('status', '==', 'active')
        .get();

      logger.info(`Found ${batchesSnap.size} active batches`);

      for (const batchDoc of batchesSnap.docs) {
        const batchData = batchDoc.data();
        const batchId = batchDoc.id;
        const batchNumber = batchData.batchNumber || batchId;

        await backupBatch(batchId, batchNumber, 'daily');
      }
    } catch (err) {
      logger.error('Batch backup failed', { error: String(err) });
    }

    // 2. Backup global collections
    await backupGlobalCollections(timestamp);

    // 3. Legacy docs without batchId (batch-scoped collections only) —
    //    these were previously never backed up anywhere.
    await backupLegacyDocs(timestamp);

    logger.info('Daily backup complete');
  }
);

// ═══════════════════════════════════════════════════════════
// HELPER: Backup a single batch (paginated, capped)
// ═══════════════════════════════════════════════════════════
async function backupBatch(batchId, batchNumber, trigger) {
  const db = getFirestore();
  const bucket = getStorage().bucket();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = `backups/batches/${batchNumber}/${timestamp}_${trigger}`;

  logger.info(`Backing up batch ${batchNumber}: ${backupPath}`);

  let totalDocs = 0;
  const truncatedCollections = [];

  for (const colName of BATCH_COLLECTIONS) {
    try {
      const { docs, truncated } = await fetchCollectionDocs(db, colName, { whereBatchId: batchId });
      if (docs.length === 0) continue;
      if (truncated) truncatedCollections.push(colName);
      await saveJson(bucket, `${backupPath}/${colName}.json`, docs, {
        collection: colName, batchId, batchNumber, trigger,
        truncated: String(truncated),
      });
      totalDocs += docs.length;
      logger.info(`  ${colName}: ${docs.length} docs${truncated ? ' (TRUNCATED at cap)' : ''}`);
    } catch (err) {
      logger.error(`  ${colName}: FAILED`, { error: String(err) });
    }
  }

  // Save batch manifest
  const manifest = {
    batchId,
    batchNumber,
    trigger,
    timestamp,
    collections: BATCH_COLLECTIONS.length,
    totalDocs,
    truncatedCollections,
    docCapPerCollection: BACKUP_DOC_CAP_PER_COLLECTION,
    permanent: true,
    note: `BSF Batch ${batchNumber} — ${trigger} backup`,
  };

  await bucket.file(`${backupPath}/manifest.json`).save(
    JSON.stringify(manifest, null, 2),
    { metadata: { contentType: 'application/json' } }
  );

  logger.info(`Batch ${batchNumber} backup: ${totalDocs} docs`);
}

// ═══════════════════════════════════════════════════════════
// HELPER: Backup global collections (paginated, capped)
// ═══════════════════════════════════════════════════════════
async function backupGlobalCollections(timestamp) {
  const db = getFirestore();
  const bucket = getStorage().bucket();
  const backupPath = `backups/global/${timestamp}`;

  logger.info(`Backing up global collections: ${backupPath}`);

  let totalDocs = 0;
  const truncatedCollections = [];

  for (const colName of GLOBAL_COLLECTIONS) {
    try {
      const { docs, truncated } = await fetchCollectionDocs(db, colName);
      if (docs.length === 0) continue;
      if (truncated) truncatedCollections.push(colName);
      await saveJson(bucket, `${backupPath}/${colName}.json`, docs, {
        collection: colName, type: 'global', truncated: String(truncated),
      });
      totalDocs += docs.length;
      logger.info(`  ${colName}: ${docs.length} docs${truncated ? ' (TRUNCATED at cap)' : ''}`);
    } catch (err) {
      logger.error(`  ${colName}: FAILED`, { error: String(err) });
    }
  }

  // Save global manifest
  const manifest = {
    type: 'global',
    timestamp,
    collections: GLOBAL_COLLECTIONS.length,
    totalDocs,
    truncatedCollections,
    docCapPerCollection: BACKUP_DOC_CAP_PER_COLLECTION,
    permanent: true,
    note: 'BSF Training Command ERP — Global data backup',
  };

  await bucket.file(`${backupPath}/manifest.json`).save(
    JSON.stringify(manifest, null, 2),
    { metadata: { contentType: 'application/json' } }
  );

  logger.info(`Global backup: ${totalDocs} docs`);
}

// ═══════════════════════════════════════════════════════════
// HELPER: Backup legacy docs without batchId (batch collections)
// Firestore cannot query "field missing", so this is a paginated full
// scan filtered in memory, capped per collection like everything else.
// ═══════════════════════════════════════════════════════════
async function backupLegacyDocs(timestamp) {
  const db = getFirestore();
  const bucket = getStorage().bucket();
  const backupPath = `backups/global/legacy/${timestamp}`;

  logger.info(`Backing up legacy (no-batchId) docs: ${backupPath}`);

  let totalDocs = 0;
  const truncatedCollections = [];

  for (const colName of BATCH_COLLECTIONS) {
    try {
      const { docs, truncated } = await fetchCollectionDocs(db, colName, { legacyOnly: true });
      if (docs.length === 0) continue;
      if (truncated) truncatedCollections.push(colName);
      await saveJson(bucket, `${backupPath}/${colName}.json`, docs, {
        collection: colName, type: 'legacy-no-batchId', truncated: String(truncated),
      });
      totalDocs += docs.length;
      logger.info(`  legacy ${colName}: ${docs.length} docs${truncated ? ' (TRUNCATED at cap)' : ''}`);
    } catch (err) {
      logger.error(`  legacy ${colName}: FAILED`, { error: String(err) });
    }
  }

  const manifest = {
    type: 'legacy-no-batchId',
    timestamp,
    collections: BATCH_COLLECTIONS.length,
    totalDocs,
    truncatedCollections,
    docCapPerCollection: BACKUP_DOC_CAP_PER_COLLECTION,
    permanent: true,
    note: 'Docs without batchId (legacy, predate batch scoping) — from batch-scoped collections',
  };
  await bucket.file(`${backupPath}/manifest.json`).save(
    JSON.stringify(manifest, null, 2),
    { metadata: { contentType: 'application/json' } }
  );

  logger.info(`Legacy backup: ${totalDocs} docs`);
}

// ═══════════════════════════════════════════════════════════
// 4) RESTORE — callable, DEVELOPER-ONLY (C3)
//    data: { backupPath: string, collections?: string[] }
//
// DESIGN (deliberate, never overwrites live docs):
//   • backupPath must be a `backups/...` snapshot dir created by the
//     triggers above (validated — no `..`, no absolute paths).
//   • Every restored doc is written to a STAGING collection
//     `restore_<yyyymmddHHMM>_<originalCollection>` with the SAME doc id.
//     A human then reviews the staging data and promotes it (manual /
//     scripted) — the function itself never writes to a live collection.
//   • Capped at RESTORE_DOC_CAP_PER_COLLECTION docs per collection,
//     written in 400-doc batches. Subcollections are NOT restored
//     (backups only hold top-level docs — e.g. stock_ledgers/sizes).
//   • Only `isDeveloper` accounts may call it; CC cannot (a restore is an
//     owner operation, and a wrong restore is destructive even staged).
// ═══════════════════════════════════════════════════════════
export const restoreBackup = onCall(
  { timeoutSeconds: 540, memory: '1GiB' },
  async (request) => {
    if (!request?.auth?.uid) {
      throw new HttpsError('unauthenticated', 'Sign-in required.');
    }
    const db = getFirestore();
    const callerSnap = await db.collection('users').doc(request.auth.uid).get();
    const caller = callerSnap.exists ? callerSnap.data() || {} : {};
    if (caller.isActive === false || caller.isDeveloper !== true) {
      throw new HttpsError('permission-denied', 'Restore sirf developer/owner kar sakta hai.');
    }

    const backupPath = String(request.data?.backupPath || '').replace(/^\/+/, '');
    if (!/^backups\/(batches\/[^/]+\/[^/_][^/]*|global\/[^/]+|global\/legacy\/[^/]+)$/.test(backupPath)
      || backupPath.includes('..')) {
      throw new HttpsError('invalid-argument', 'backupPath must be a backups/... snapshot directory (e.g. backups/global/<timestamp>).');
    }
    const requested = Array.isArray(request.data?.collections)
      ? request.data.collections.map((c) => String(c)).filter(Boolean) : null;

    const bucket = getStorage().bucket();
    const manifestFile = bucket.file(`${backupPath}/manifest.json`);
    const [manifestExists] = await manifestFile.exists();
    if (!manifestExists) {
      throw new HttpsError('failed-precondition', `No manifest.json at ${backupPath} — ye backup snapshot nahi hai.`);
    }
    const [files] = await bucket.getFiles({ prefix: `${backupPath}/` });
    const collectionFiles = files
      .map((f) => f.name.slice(backupPath.length + 1))
      .filter((n) => n.endsWith('.json') && n !== 'manifest.json' && !n.includes('/'))
      .map((n) => n.slice(0, -'.json'.length));
    const wanted = requested
      ? collectionFiles.filter((c) => requested.includes(c)) : collectionFiles;
    if (wanted.length === 0) {
      throw new HttpsError('invalid-argument', 'Is snapshot me koi restore karne layak collection nahi mili (collections filter check karo).');
    }

    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 12);
    const stagingPrefix = `restore_${stamp}`;
    const restored = {};
    const truncated = [];
    for (const colName of wanted) {
      const [contents] = await bucket.file(`${backupPath}/${colName}.json`).download();
      let docs;
      try {
        docs = JSON.parse(contents.toString('utf8'));
      } catch {
        throw new HttpsError('failed-precondition', `Backup file ${colName}.json corrupt hai (JSON parse fail).`);
      }
      if (!Array.isArray(docs)) throw new HttpsError('failed-precondition', `Backup file ${colName}.json ka format galat hai.`);
      const slice = docs.slice(0, RESTORE_DOC_CAP_PER_COLLECTION);
      if (docs.length > slice.length) truncated.push(colName);
      const stagingCol = `${stagingPrefix}_${colName}`;
      for (let i = 0; i < slice.length; i += RESTORE_BATCH_SIZE) {
        const batch = db.batch();
        for (const entry of slice.slice(i, i + RESTORE_BATCH_SIZE)) {
          if (!entry || typeof entry.id !== 'string' || !entry.id || typeof entry.data !== 'object' || !entry.data) continue;
          batch.set(db.collection(stagingCol).doc(entry.id), entry.data);
        }
        await batch.commit();
      }
      restored[colName] = slice.length;
      logger.info(`Restore staged ${colName}: ${slice.length} docs -> ${stagingCol}`);
    }

    // Staging manifest so the reviewer knows what came from where.
    await db.collection(`${stagingPrefix}_manifest`).doc('info').set({
      backupPath, stagingPrefix, restored, truncated,
      restoredBy: request.auth.uid, restoredAt: new Date().toISOString(),
      note: 'STAGING ONLY — live collections ko overwrite NAHI kiya gaya. Review karke manually promote karo.',
    });
    return { stagingPrefix, restored, truncated };
  },
);
