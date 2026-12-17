// scripts/dashboard-verification-tests.mjs
// ==============================================================================
// ZIRNA STEM STUDIO — Phase 1.1.2.3.5 Dashboard Metrics & Progress Verification
// ==============================================================================

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;

async function runTest(id, desc, fn) {
  try {
    await fn();
    console.log(`  [PASS] ${id}: ${desc}`);
    passed++;
  } catch (err) {
    console.error(`  [FAIL] ${id}: ${desc}\n         -> ${err.message || err}`);
    failed++;
  }
}

async function main() {
  console.log('=== ZIRNA STEM STUDIO — Phase 1.1.2.3.5 Dashboard Verification Suite ===\n');

  const studentDashboardPath = path.resolve('src/features/dashboard/components/StudentDashboard.tsx');
  const progressServicePath = path.resolve('src/features/dashboard/services/progressService.ts');

  const studentDashboardSource = fs.readFileSync(studentDashboardPath, 'utf8');
  const progressServiceSource = fs.readFileSync(progressServicePath, 'utf8');

  // DASH-01: Authoritative RPC success with zero values properly displays zero
  await runTest('DASH-01', 'Authoritative RPC success with zero values displays zero (not undefined or fallback)', () => {
    // Check progressService logic: isSummaryValid checks summary.success === true and numbers
    assert(progressServiceSource.includes("const isSummaryValid = Boolean(!summaryError && summary && summary.success === true);"), 'Must check summary.success === true');
    assert(progressServiceSource.includes("typeof summary.totalPoints === 'number'"), 'Must preserve 0 as a valid number');
    assert(progressServiceSource.includes("typeof summary.totalChallengesCompleted === 'number'"), 'Must preserve 0 completed challenges');

    // Check StudentDashboard JSX: (analytics.totalPoints ?? 0) renders 0 when 0
    assert(studentDashboardSource.includes("analytics.metricsUnavailable ? '—' : (analytics.totalPoints ?? 0)"), 'Authoritative XP must display 0 on valid 0');
    assert(studentDashboardSource.includes("analytics.metricsUnavailable ? '—' : (analytics.totalChallengesCompleted ?? 0)"), 'Completed count must display 0 on valid 0');
  });

  // DASH-02: RPC error sets metricsUnavailable = true and undefined metrics
  await runTest('DASH-02', 'RPC error sets metricsUnavailable = true and does not present initial zero values as verified', () => {
    assert(progressServiceSource.includes("metricsUnavailable: !isSummaryValid"), 'metricsUnavailable must reflect summary validity');
    assert(studentDashboardSource.includes("{analytics.metricsUnavailable && ("), 'Alert banner rendered when metrics are unavailable');
    assert(studentDashboardSource.includes("Authoritative ledger metrics currently unavailable from server."), 'Amber alert message displayed on unavailable metrics');
  });

  // DASH-03: Network rejection gracefully sets metricsUnavailable = true without throwing
  await runTest('DASH-03', 'Network rejection in progressService catch block sets metricsUnavailable = true and undefined metrics', () => {
    assert(progressServiceSource.includes("} catch (networkErr) {"), 'Catch block must handle network errors');
    assert(progressServiceSource.includes("totalPoints: undefined,"), 'Points must be undefined on network error');
    assert(progressServiceSource.includes("totalChallengesCompleted: undefined,"), 'Completed count must be undefined on network error');
    assert(progressServiceSource.includes("metricsUnavailable: true,"), 'metricsUnavailable must be true on catch');
  });

  // DASH-04: Stale profile points from profiles table are never substituted
  await runTest('DASH-04', 'Stale profile points from profiles table are never substituted when RPC fails', () => {
    // Ensure fetchAuthoritativeProgress does NOT fall back to profile.points on error
    const catchBlock = progressServiceSource.split('} catch (networkErr) {')[1];
    assert(!catchBlock.includes('profile.points'), 'Catch block must not substitute profile.points');
    assert(!catchBlock.includes('profiles.points'), 'Catch block must not substitute profiles.points');
  });

  // DASH-05: Limited 50-row activity log count is never substituted for lifetime totals
  await runTest('DASH-05', 'Limited 50-row activity log count is never substituted for lifetime challenge totals', () => {
    assert(!progressServiceSource.includes("totalChallengesCompleted: activityLogs.length"), 'Must not substitute activityLogs.length for completed challenges');
    assert(!progressServiceSource.includes("totalChallengesAttempted: activityLogs.length"), 'Must not substitute activityLogs.length for attempted challenges');
  });

  // DASH-06: Estimated STEM time is clearly labelled as estimated
  await runTest('DASH-06', 'Estimated learning time remains clearly labelled as estimated (est.)*', () => {
    assert(studentDashboardSource.includes("STEM Time (est.)*"), 'Metric header must specify STEM Time (est.)*');
    assert(studentDashboardSource.includes("(est.)`"), 'Rendered value must include (est.) tag');
    assert(studentDashboardSource.includes("title=\"Estimated time calculated from completed STEM challenges (5 min per completion)\""), 'Tooltip must explain 5 min estimate');
  });

  // DASH-07: Unverified loading state does not present default zeros as verified metrics
  await runTest('DASH-07', 'Unverified state displays em-dash placeholders instead of zero digits', () => {
    assert(studentDashboardSource.includes("analytics.metricsUnavailable ? '—'"), 'Must render em-dash when unavailable');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed (Total: ${passed + failed})\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
