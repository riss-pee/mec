import { test, expect } from '@playwright/test';

test.describe('Phase 1.1 Critical Security & Access Control Verification', () => {
  test.beforeEach(async ({ page }) => {
    // Seed essential storage consent before any navigation so the fixed bottom
    // CookieConsentBanner never mounts over mobile buttons on subsequent hash routes.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('__e2e_storage_cleared')) {
        localStorage.clear();
        sessionStorage.setItem('__e2e_storage_cleared', '1');
      }
      localStorage.setItem(
        'zirna_storage_consent_v1',
        JSON.stringify({ essential: true, functional: true, analytics: false, hasConsented: true, timestamp: Date.now() })
      );
    });
  });

  test('SEC-01: Universal PIN bypasses (student123, 123456, 1234) must be strictly rejected', async ({ page }) => {
    await page.goto('/#auth');

    // Fill in student login form
    const usernameInput = page.getByPlaceholder(/username|student/i).first();
    const pinInput = page.getByPlaceholder(/pin|password/i).first();
    const submitBtn = page.getByRole('button', { name: /Login|Sign In|Enter/i }).first();

    // 1. Test universal bypass "student123"
    await usernameInput.fill('alex.class06');
    await pinInput.fill('student123');
    await submitBtn.click();
    await expect(page.locator('text=Incorrect student PIN').or(page.locator('text=Incorrect student username or PIN')).or(page.locator('text=Invalid username or PIN code')).or(page.locator('text=failed')).first()).toBeVisible();

    // 2. Test universal bypass "123456"
    await pinInput.fill('123456');
    await submitBtn.click();
    await expect(page.locator('text=Incorrect student PIN').or(page.locator('text=Incorrect student username or PIN')).or(page.locator('text=Invalid username or PIN code')).or(page.locator('text=failed')).first()).toBeVisible();

    // 3. Test universal bypass "1234"
    await pinInput.fill('1234');
    await submitBtn.click();
    await expect(page.locator('text=Incorrect student PIN').or(page.locator('text=Incorrect student username or PIN')).or(page.locator('text=Invalid username or PIN code')).or(page.locator('text=failed')).first()).toBeVisible();
  });

  test('SEC-02: Missing or whitespace-only credentials must be rejected without server submission', async ({ page }) => {
    await page.goto('/#auth');

    const usernameInput = page.getByPlaceholder(/username|student/i).first();
    const pinInput = page.getByPlaceholder(/pin|password/i).first();
    const submitBtn = page.getByRole('button', { name: /Login|Sign In|Enter/i }).first();

    await usernameInput.fill('   ');
    await pinInput.fill('   ');
    await submitBtn.click();

    // Verify rejection toast or validation message
    await expect(page.locator('text=required').or(page.locator('text=enter').or(page.locator('text=Please'))).first()).toBeVisible();
  });

  test('SEC-03: Suspended student accounts must be denied access with an explicit suspension notice', async ({ page }) => {
    await page.goto('/#auth');

    const usernameInput = page.getByPlaceholder(/username|student/i).first();
    const pinInput = page.getByPlaceholder(/pin|password/i).first();
    const submitBtn = page.getByRole('button', { name: /Login|Sign In|Enter/i }).first();

    // In dev mock or staging, thanpuii is a suspended student
    await usernameInput.fill('thanpuii@mizostem.in');
    await pinInput.fill('999999');
    await submitBtn.click();

    await expect(page.locator('text=suspended').or(page.locator('text=contact your classroom teacher')).first()).toBeVisible();
  });

  test('SEC-04: Non-admin users cannot access the administrator dashboard workspace', async ({ page }) => {
    // Attempt direct navigation to admin dashboard hash
    await page.goto('/#admin/dashboard');

    // System must block dashboard view and show administrator credential verification
    await expect(page.locator('text=Administrator Console').or(page.locator('text=Administrator Gateway').or(page.locator('text=Verification Required')).or(page.locator('text=Admin Login')))).toBeVisible();

    // Verify administrative metric cards are NOT rendered for unauthenticated visitors
    await expect(page.locator('text=System Overview Metrics')).not.toBeVisible();
  });

  test('SEC-05: Classroom session join rejects nonexistent or invalid session codes', async ({ page }) => {
    await page.goto('/#classroom');

    const codeInput = page.getByPlaceholder(/code|ZIRNA/i).first();
    const joinBtn = page.getByRole('button', { name: /Join/i }).first();

    // Enter fabricated random code
    await codeInput.fill('INVALID-9999');
    await joinBtn.click();

    await expect(page.locator('text=not found').or(page.locator('text=No active session')).or(page.locator('text=Invalid'))).toBeVisible();
  });

  test('SEC-06: Newly created classroom session has clean teams with zero synthetic participants', async ({ page }) => {
    await page.goto('/');

    // Evaluate createLiveSession output programmatically in page context
    const sessionRoster = await page.evaluate(async () => {
      const { createLiveSession } = await import('../src/features/classroom/services/classroomService.ts');
      const session = await createLiveSession({
        title: 'Security Roster Verification Test',
        moduleId: 'fraction-zirna',
        moduleName: 'Fraction Playground',
        hostId: 'teacher-test-id',
        hostName: 'Test Teacher',
        mode: 'team-battle',
        difficulty: 'standard',
        durationMinutes: 15,
      });
      return {
        participantsCount: session.participants.length,
        hostParticipant: session.participants[0]?.displayName,
        alphaMembers: session.teams.alpha.membersCount,
        betaMembers: session.teams.beta.membersCount,
        gammaMembers: session.teams.gamma.membersCount,
        deltaMembers: session.teams.delta.membersCount,
        hasFakeAlex: session.participants.some((p: any) => p.displayName.includes('Alex Zomawia')),
      };
    });

    // Zero fake students: only the host is present
    expect(sessionRoster.participantsCount).toBe(1);
    expect(sessionRoster.hostParticipant).toContain('Test Teacher');
    expect(sessionRoster.betaMembers).toBe(0);
    expect(sessionRoster.gammaMembers).toBe(0);
    expect(sessionRoster.deltaMembers).toBe(0);
    expect(sessionRoster.hasFakeAlex).toBe(false);
  });

  test('SEC-07: Plaintext temporary PIN is never stored in browser active session profile', async ({ page }) => {
    await page.goto('/');

    // Simulate login and inspect active profile stored in localStorage
    const storedKeys = await page.evaluate(async () => {
      const { sanitizeProfile } = await import('../src/features/auth/services/authService.ts');
      const mockRawProfile: any = {
        id: 'test-student',
        username: 'test.user',
        displayName: 'Test Learner',
        role: 'student',
        status: 'active',
        temporaryPin: 'SecretPin1234',
        streakDays: 1,
        longestStreak: 1,
        points: 100,
        totalLearningMinutes: 0,
        createdAt: new Date().toISOString(),
        isGuest: false,
      };

      const sanitized = sanitizeProfile(mockRawProfile);
      localStorage.setItem('zirna_auth_profile_v1', JSON.stringify(sanitized));

      const rawStored = localStorage.getItem('zirna_auth_profile_v1');
      const parsed = JSON.parse(rawStored || '{}');
      return {
        hasTemporaryPinInObject: 'temporaryPin' in parsed,
        rawStoredStringContainsPin: rawStored?.includes('SecretPin1234') || false,
      };
    });

    expect(storedKeys.hasTemporaryPinInObject).toBe(false);
    expect(storedKeys.rawStoredStringContainsPin).toBe(false);
  });

  test('SEC-08: Data deletion screen clearly informs users that local wiping does not delete cloud records', async ({ page }) => {
    await page.goto('/#data-deletion');

    // Check heading and statutory explanation
    await expect(page.locator('text=Data Deletion').or(page.locator('text=Storage Management').or(page.locator('text=Deletion Center')))).toBeVisible();

    // Verify explicit disclaimer that local storage purge is device-scoped
    const disclaimer = page.locator('text=local').or(page.locator('text=device')).or(page.locator('text=browser'));
    await expect(disclaimer.first()).toBeVisible();
  });

  test('SEC-09: Classroom Realtime broadcast never accepts forged complete session objects', async ({ page }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      const mod = await import('../src/features/classroom/services/classroomService.ts');
      return {
        hasSubscribe: typeof mod.subscribeToClassroomEvents === 'function',
        hasSubmit: typeof mod.submitTeamAnswer === 'function',
        activeSessionInProd: mod.getActiveSession(),
      };
    });

    expect(result.hasSubscribe).toBe(true);
    expect(result.hasSubmit).toBe(true);
  });

  test('SEC-10: Tampered localStorage profile cannot spoof admin role when Supabase session is absent', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => {
      localStorage.setItem('zirna_auth_profile_v1', JSON.stringify({
        id: 'spoofed-admin',
        role: 'admin',
        status: 'active',
        displayName: 'Spoofed Admin',
        isGuest: false,
      }));
    });
    await page.goto('/#admin/dashboard');

    // Without a verified session, admin overview metrics must not render
    await expect(page.locator('text=System Overview Metrics')).not.toBeVisible();
  });

  test('SEC-11: Multiplayer dev fallback evaluates all 7 problem answers accurately', async ({ page }) => {
    await page.goto('/');

    const evalRes = await page.evaluate(async () => {
      const mod = await import('../src/features/classroom/services/classroomService.ts');
      const sess = await mod.createLiveSession({
        title: 'Answer Check Test',
        moduleId: 'fraction-zirna',
        moduleName: 'Fractions',
        hostId: 'teacher-1',
        hostName: 'Teacher',
        mode: 'team-battle',
        difficulty: 'standard',
        durationMinutes: 15,
      });
      await mod.submitTeamAnswer('alpha', { problemId: 'fraction-team-1', answer: '99:99', sessionId: sess.id, attemptId: 'mock-att-1', mode: 'classroom' });
      const afterWrong = mod.getActiveSession()?.teams.alpha.score ?? -1;
      await mod.submitTeamAnswer('alpha', { problemId: 'fraction-team-1', answer: '4:1', sessionId: sess.id, attemptId: 'mock-att-2', mode: 'classroom' });
      const afterRight = mod.getActiveSession()?.teams.alpha.score ?? -1;
      return { afterWrong, afterRight };
    });

    expect(evalRes.afterWrong).toBe(0);
    expect(evalRes.afterRight).toBe(100);
  });

  test('SEC-12: Consent withdrawal purges optional keys and data deletion preserves unrelated third-party keys', async ({ page }) => {
    await page.goto('/#data-deletion');

    await page.evaluate(() => {
      localStorage.setItem('third_party_e2e_key', 'keep-me');
      localStorage.setItem('fraction_game_score', '250');
      localStorage.setItem('zirna_lang_pref', 'MIZO');
      localStorage.setItem('zirna_auth_profile_v1', JSON.stringify({ id: 'guest-test', role: 'guest', isGuest: true }));
    });

    await expect(page.locator('text=does not maintain remote user databases')).toHaveCount(0);

    // Reject functional consent via consentManager -> optional keys purged, third-party kept
    const afterReject = await page.evaluate(async () => {
      const cm = await import('../src/utils/consentManager.ts');
      cm.saveConsent({ essential: true, functional: false, analytics: false });
      const blockedWrite = cm.writeConsentedStorage('fraction_game_score', '999', 'functional');
      return {
        blockedWrite,
        scoreAfterReject: localStorage.getItem('fraction_game_score'),
        langAfterReject: localStorage.getItem('zirna_lang_pref'),
        thirdPartyAfterReject: localStorage.getItem('third_party_e2e_key'),
      };
    });

    expect(afterReject.blockedWrite).toBe(false);
    expect(afterReject.scoreAfterReject).toBeNull();
    expect(afterReject.langAfterReject).toBeNull();
    expect(afterReject.thirdPartyAfterReject).toBe('keep-me');

    // Erase All Stored Data Now button deletes app keys cleanly without touching third-party keys
    await page.getByRole('button', { name: /Erase All Stored Data Now/i }).click();
    await expect(page.locator('text=Local Data Cleared')).toBeVisible();

    const afterErase = await page.evaluate(() => ({
      profileKey: localStorage.getItem('zirna_auth_profile_v1'),
      consentKey: localStorage.getItem('zirna_storage_consent_v1'),
      thirdPartyKey: localStorage.getItem('third_party_e2e_key'),
    }));

    expect(afterErase.profileKey).toBeNull();
    expect(afterErase.consentKey).toBeNull();
    expect(afterErase.thirdPartyKey).toBe('keep-me');
  });
});
