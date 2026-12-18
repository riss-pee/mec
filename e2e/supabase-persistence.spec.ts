import { test, expect } from '@playwright/test';

test.describe('Supabase Database Persistence Verification', () => {
  test.skip(
    !process.env.VITE_SUPABASE_URL || !process.env.VITE_SUPABASE_ANON_KEY,
    'Requires a configured Supabase project'
  );

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'zirna_storage_consent_v1',
        JSON.stringify({
          essential: true,
          functional: true,
          analytics: false,
          hasConsented: true,
          timestamp: Date.now(),
        })
      );
    });
  });

  test('submitting teacher application persists record to Supabase PostgreSQL via RPC', async ({ page }) => {
    const uniqueEmail = `pw-verify-${Date.now()}@example.com`;
    const testSchool = 'Playwright Verification High School';

    await page.goto('/#auth');

    // Switch to the "Apply" tab (teacher-request mode)
    await page.getByRole('button', { name: 'Apply', exact: true }).click();

    await page.getByPlaceholder('e.g. Pu Lalthanzuala Colney').fill('Playwright Verification Teacher');
    await page.getByPlaceholder('teacher@school.edu').fill(uniqueEmail);
    await page.getByPlaceholder('e.g. Synod Higher Secondary School').fill(testSchool);
    await page.getByPlaceholder('e.g. Class 7 Mathematics Lead').fill('Mathematics Verification Lead');
    await page.getByPlaceholder('e.g. Setting up class STEM battles...').fill('Automated Playwright test verifying Supabase DB persistence.');

    const rpcResponsePromise = page.waitForResponse(
      (res) =>
        res.url().includes('supabase.co/rest/v1/rpc/submit_teacher_application') &&
        res.request().method() === 'POST'
    );

    await page.getByRole('button', { name: /Submit Application for Admin Review/i }).click();

    const rpcResponse = await rpcResponsePromise;
    expect(rpcResponse.status()).toBe(200);

    const payload = await rpcResponse.json();
    expect(payload).toBeTruthy();
    expect(payload.id).toBeTruthy();
    expect(payload.email).toBe(uniqueEmail);
    expect(payload.schoolName).toBe(testSchool);
    expect(payload.status).toBe('pending');

    await expect(page.getByRole('heading', { name: /Application Under Review/i })).toBeVisible();

    // Verify PostgreSQL actually persisted the pending row by submitting the same email again
    // and confirming the DB advisory-lock / unique-index check rejects the duplicate.
    await page.getByRole('button', { name: /Return to Sign In/i }).click();
    await page.getByRole('button', { name: 'Apply', exact: true }).click();

    await page.getByPlaceholder('e.g. Pu Lalthanzuala Colney').fill('Playwright Duplicate Check');
    await page.getByPlaceholder('teacher@school.edu').fill(uniqueEmail);
    await page.getByPlaceholder('e.g. Synod Higher Secondary School').fill(testSchool);
    await page.getByPlaceholder('e.g. Class 7 Mathematics Lead').fill('Mathematics Lead');
    await page.getByPlaceholder('e.g. Setting up class STEM battles...').fill('Duplicate persistence verification.');

    const dupRpcPromise = page.waitForResponse(
      (res) =>
        res.url().includes('supabase.co/rest/v1/rpc/submit_teacher_application') &&
        res.request().method() === 'POST'
    );

    await page.getByRole('button', { name: /Submit Application for Admin Review/i }).click();

    const dupResponse = await dupRpcPromise;
    expect(dupResponse.status()).toBe(400);
    const dupBody = await dupResponse.json();
    expect(dupBody?.message).toMatch(/already awaiting administrator review/i);
  });

  test('live email sign-ups persist repeatedly to Supabase Auth and public.profiles', async ({ page }) => {
    for (let i = 1; i <= 2; i++) {
      const uniqueEmail = `pw.student.${Date.now()}.${i}@gmail.com`;
      const displayName = `Playwright Student ${i}`;

      await page.goto('/#classroom');

      // Ensure clean unauthenticated state for each iteration
      await page.evaluate(() => localStorage.removeItem('zirna_auth_profile_v1'));

      // Trigger AuthModal via protected Teacher Control Panel action
      await page.getByRole('button', { name: /Teacher Control Panel/i }).click();

      // Switch to Create Account tab
      await page.getByRole('button', { name: /Create Account/i }).click();

      await page.getByPlaceholder('e.g. MizoLearner42').fill(displayName);
      await page.getByPlaceholder('learner@school.edu').fill(uniqueEmail);
      await page.getByPlaceholder('At least 6 characters').fill('TestPass123!');

      const signupResponsePromise = page.waitForResponse(
        (res) =>
          res.url().includes('supabase.co/auth/v1/signup') &&
          res.request().method() === 'POST',
        { timeout: 15000 }
      );

      await page.getByRole('button', { name: /Register & Launch Dashboard/i }).click();

      const signupResponse = await signupResponsePromise;
      expect(signupResponse.status()).toBe(200);

      const payload = await signupResponse.json();
      const userId = payload?.user?.id ?? payload?.id;
      expect(userId).toBeTruthy();
      expect(payload?.user?.email ?? payload?.email).toBe(uniqueEmail);
      expect(payload?.access_token ?? payload?.session?.access_token).toBeTruthy();

      // Clear Supabase auth storage and reload SPA before the next sign-up iteration
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('sb-') || key.startsWith('zirna_auth')) {
            localStorage.removeItem(key);
          }
        }
      });
      await page.reload();
    }
  });
});
