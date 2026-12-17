/**
 * ZIRNA STEM STUDIO — Merge-Time Audit Archive Pruning Helper
 *
 * Lists (dry-run default) or removes (`--apply`) historical audit zip archives,
 * patch snapshots, phase reports, and raw log folders when preparing a clean
 * merge from `audit/phase-1` into `ver`.
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const APPLY = process.argv.includes('--apply');

const ROOT_PATTERNS = [
  /^PHASE_1.*\.zip$/i,
  /^PHASE_1.*\.md$/i,
  /^phase-.*\.patch$/i,
  /^CHANGED_FILES\.md$/i,
  /^THIRD_PARTY_AUDIT\.md$/i,
  /^SECURITY_REMEDIATION\.md$/i,
  /^RLS_SECURITY_MATRIX\.md$/i,
  /^PRIVACY_AUDIT\.md$/i,
  /^STUDENT_.*AUTHENTICATION_DESIGN\.md$/i,
];

const TARGET_DIRS = ['logs'];

const candidates = [];

for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
  if (entry.isFile() && ROOT_PATTERNS.some((rx) => rx.test(entry.name))) {
    candidates.push(entry.name);
  }
}

for (const dir of TARGET_DIRS) {
  const full = path.join(ROOT, dir);
  if (fs.existsSync(full)) {
    candidates.push(dir);
  }
}

console.log(`Audit Archive Pruning Helper (${APPLY ? 'APPLY MODE' : 'DRY-RUN MODE'})`);
if (candidates.length === 0) {
  console.log('No audit archive files or log directories found.');
  process.exit(0);
}

for (const rel of candidates.sort()) {
  const full = path.join(ROOT, rel);
  if (APPLY) {
    fs.rmSync(full, { recursive: true, force: true });
    console.log(`  [REMOVED] ${rel}`);
  } else {
    console.log(`  [CANDIDATE] ${rel}`);
  }
}

if (!APPLY) {
  console.log(`\nDry-run found ${candidates.length} item(s). Re-run with --apply on a release merge branch before tagging \`ver\`.`);
}
