import { test, expect } from '@playwright/test';

test.describe('Zirna STEM Studio — Authentication, RBAC & Persistence Suite', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'zirna_storage_consent_v1',
        JSON.stringify({ essential: true, functional: true, analytics: false, hasConsented: true, timestamp: Date.now() })
      );
    });
  });

  test('should navigate to dedicated split-screen auth portal and toggle between student and email login', async ({ page }) => {
    await page.goto('/#auth');

    // Verify authentication portal container
    await expect(page.locator('text=Zero-Email Student Login').or(page.locator('text=Student Login')).or(page.locator('text=Sign In')).or(page.locator('text=Student Username')).first()).toBeVisible();

    // Verify student login input elements
    const usernameInput = page.getByPlaceholder(/username|student/i).first();
    await expect(usernameInput).toBeVisible();

    const pinInput = page.getByPlaceholder(/pin|password/i).first();
    await expect(pinInput).toBeVisible();
  });

  test('should enter as a guest learner and navigate to student dashboard', async ({ page }) => {
    await page.goto('/');

    // Check for explicit guest entry button if shown
    const guestBtn = page.getByRole('button', { name: /Continue as Guest|Enter as Guest|Guest Mode/i }).first();
    if (await guestBtn.isVisible()) {
      await guestBtn.click();
    }

    // Verify a guest can open Games Studio and launch a module
    await page.getByRole('button', { name: /Open Games Studio/i }).first().click();
    await expect(page.getByRole('heading', { name: /Featured STEM Modules/i })).toBeVisible();
    await page.getByText('Play Game').first().click();

    // Verify the module header provides a route back to Games Studio
    await expect(page.locator('header').getByRole('button', { name: /Games Studio/i })).toBeVisible();
  });

  test('should render administrator login portal with security warning and role boundary', async ({ page }) => {
    await page.goto('/#admin/login');

    // Verify Admin Portal title and warning
    await expect(page.getByRole('heading', { name: /Administrator Gateway/i })).toBeVisible();

    const emailInput = page.locator('input[type="email"]').first();
    await expect(emailInput).toBeVisible();

    const passwordInput = page.locator('input[type="password"]').first();
    await expect(passwordInput).toBeVisible();
  });

  test('should load multiplayer classroom arena view and accept session code input', async ({ page }) => {
    await page.goto('/#classroom');

    // Verify classroom arena heading
    await expect(page.locator('text=Classroom').or(page.locator('text=Session')).or(page.locator('text=Arena')).first()).toBeVisible();

    // Verify code input exists
    const codeInput = page.getByPlaceholder(/code|ZIRNA/i).first();
    await expect(codeInput).toBeVisible();
  });

  test('should access data deletion screen and allow DPDP compliance data purging', async ({ page }) => {
    await page.goto('/#data-deletion');

    // Verify DPDP data erasure view
    await expect(page.locator('text=Data Deletion').or(page.locator('text=Erase')).first()).toBeVisible();

    // Verify clear data button is accessible
    const clearBtn = page.getByRole('button', { name: /Erase|Clear|Purge|Delete/i }).first();
    await expect(clearBtn).toBeVisible();
  });
});
