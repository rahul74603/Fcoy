// ═══════════════════════════════════════════════════════════════
// LINT CHECKS — small zero-dependency static guards (M15)
// ───────────────────────────────────────────────────────────────
// Runs as part of `npm run lint`. These guard regressions that tsc
// cannot see:
//   - H9:  no typecheck escape hatch (skip_typecheck) in CI workflows
//   - M20: no live browser AI keys in preview builds, and
//          VITE_AI_ALLOW_BROWSER_KEYS=false set explicitly
//   - M20: production build env must not inject browser AI keys either
//
// Run: node scripts/lint-checks.mjs
// ═══════════════════════════════════════════════════════════════

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

let failures = 0;
const check = (cond, msg) => {
  if (cond) {
    console.log(`  ✓ ${msg}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${msg}`);
  }
};

console.log('■ CI WORKFLOWS (H9)');
const deploy = read('.github/workflows/deploy.yml');
const preview = read('.github/workflows/preview.yml');
check(
  !/skip_typecheck/.test(deploy),
  'deploy.yml has no skip_typecheck escape hatch'
);
check(
  !/skip_typecheck/.test(preview),
  'preview.yml has no skip_typecheck escape hatch'
);
check(
  /npx tsc --noEmit -p tsconfig\.json/.test(deploy),
  'deploy.yml runs typecheck unconditionally'
);
check(
  /npx tsc --noEmit -p tsconfig\.json/.test(preview),
  'preview.yml runs typecheck unconditionally'
);
check(
  /npm test/.test(deploy) && /npm test/.test(preview),
  'both workflows run npm test'
);

console.log('\n■ PREVIEW BUILD SECRETS (M20)');
check(
  !/VITE_GROQ_API_KEY/.test(preview),
  'preview.yml injects no VITE_GROQ_API_KEY*'
);
check(
  !/VITE_GEMINI_API_KEY/.test(preview),
  'preview.yml injects no VITE_GEMINI_API_KEY*'
);
check(
  !/VITE_PINECONE_API_KEY/.test(preview),
  'preview.yml injects no VITE_PINECONE_API_KEY'
);
check(
  !/VITE_PINECONE_HOST/.test(preview),
  'preview.yml injects no VITE_PINECONE_HOST'
);
check(
  /VITE_AI_ALLOW_BROWSER_KEYS:\s*'false'/.test(preview),
  'preview.yml sets VITE_AI_ALLOW_BROWSER_KEYS=false'
);

console.log('\n■ PRODUCTION BUILD SECRETS (M20)');
check(
  !/VITE_GROQ_API_KEY/.test(deploy),
  'deploy.yml injects no VITE_GROQ_API_KEY*'
);
check(
  !/VITE_GEMINI_API_KEY/.test(deploy),
  'deploy.yml injects no VITE_GEMINI_API_KEY*'
);
check(!/VITE_PINECONE/.test(deploy), 'deploy.yml injects no VITE_PINECONE_*');

console.log(`\n══════════════════════════════════════`);
if (failures) {
  console.log(`LINT CHECKS FAILED: ${failures} check(s)`);
  process.exit(1);
}
console.log('All lint checks passed.');
