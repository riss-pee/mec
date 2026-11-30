/**
 * ZIRNA STEM STUDIO — Phase 1.1.2.3.14 Production Bundle Verification Scanner
 *
 * Scans the compiled Vite production output (dist/) to prove HIGH-01 & MEDIUM-03:
 * zero demo credentials, quick-fill strings, or false "no remote DB" copy exist
 * in the production bundle.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIST_DIR = path.resolve(process.cwd(), 'dist');

const FORBIDDEN_PATTERNS = [
  { id: 'DEMO-USERNAME', pattern: /alex\.class06/i, reason: 'Demo student username must not exist in production bundle' },
  { id: 'DEMO-TEACHER-EMAIL', pattern: /teacher@zirnastem\.org/i, reason: 'Demo teacher email must not exist in production bundle' },
  { id: 'DEMO-ADMIN-EMAIL', pattern: /admin@zirnastem\.org/i, reason: 'Demo admin email must not exist in production bundle' },
  { id: 'DEMO-PIN-829410', pattern: /829410/, reason: 'Demo student PIN 829410 must not exist in production bundle' },
  { id: 'DEMO-PASS-TEACHER123', pattern: /teacher123/i, reason: 'Demo teacher password must not exist in production bundle' },
  { id: 'DEMO-PASS-ADMIN123', pattern: /admin123/i, reason: 'Demo admin password must not exist in production bundle' },
  { id: 'DEMO-PASS-STUDENT123', pattern: /student123/i, reason: 'Universal student123 bypass string must not exist in production bundle' },
  { id: 'DEMO-PASS-DEVLOCAL', pattern: /dev-teacher-local/i, reason: 'Local dev teacher password must not exist in production bundle' },
  { id: 'DEMO-UI-FILL-STUDENT', pattern: /Fill Demo Student/i, reason: 'Demo student auto-fill UI text must not exist in production bundle' },
  { id: 'DEMO-UI-FILL-TEACHER', pattern: /Fill Demo Teacher/i, reason: 'Demo teacher auto-fill UI text must not exist in production bundle' },
  { id: 'DEMO-UI-FILL-ADMIN', pattern: /Auto-fill Owner Admin Demo Credentials/i, reason: 'Demo admin auto-fill UI text must not exist in production bundle' },
  { id: 'FALSE-PRIVACY-CLAIM', pattern: /does not maintain remote user databases/i, reason: 'False "does not maintain remote user databases" claim must not exist in production bundle' },
];

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else if (/\.(js|html|css)$/i.test(entry.name)) out.push(full);
  }
  return out;
}

if (!fs.existsSync(DIST_DIR)) {
  console.error('ERROR: dist/ directory not found. Run `npm run build` first.');
  process.exit(1);
}

const files = walkFiles(DIST_DIR);
console.log(`Scanning ${files.length} production bundle artifact(s) in dist/...`);

let violations = 0;
for (const file of files) {
  const rel = path.relative(process.cwd(), file);
  const content = fs.readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(content)) {
      console.error(`  [FAIL] ${rule.id} found in ${rel}: ${rule.reason}`);
      violations++;
    }
  }
}

if (violations > 0) {
  console.error(`\nFAILED: ${violations} forbidden string(s) detected in production bundle.`);
  process.exit(1);
}

console.log(`PASS: All ${FORBIDDEN_PATTERNS.length} checks passed across ${files.length} dist/ files (0 demo secrets/leaks found).`);
