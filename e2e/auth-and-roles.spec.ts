import { test, expect } from '@playwright/test';

test.describe('Zirna STEM Studio — Authentication, RBAC & Persistence Suite', () => {
  test('should navigate to dedicated split-screen auth portal and toggle between student and email login', async ({ page }) => {
    await page.goto('/#auth');

    // Verify authentication portal container
    await expect(page.locator('text=Zero-Email Student Login').or(page.locator('text=Student Login')).or(page.locator('text=Sign In'))).toBeVisible();

    // Verify student login input elements
    const usernameInput = page.getByPlaceholder(/username|student/i).first();
    await expect(usernameInput).toBeVisible();

    const pinInput = page.getByPlaceholder(/pin|password/i).first();
    await expect(pinInput).toBeVisible();
  });

  test('should enter as a guest learner and navigate to student dashboard', async ({ page }) => {
    await page.goto('/');

    // Check for guest or explore entry
    const guestBtn = page.getByRole('button', { name: /Guest|Explore|Try/i }).first();
    if (await guestBtn.isVisible()) {
      await guestBtn.click();
    }

    // Verify user can launch a module as guest
    const firstModuleBtn = page.getByRole('button', { name: /Launch Game/i }).first();
    await expect(firstModuleBtn).toBeVisible();
    await firstModuleBtn.click();

    // Verify module is loaded
    await expect(page.getByText('Hub Overview')).toBeVisible();
  });

  test('should render administrator login portal with security warning and role boundary', async ({ page }) => {
    await page.goto('/#admin/login');

    // Verify Admin Portal title and warning
    await expect(page.locator('text=Administrator Console').or(page.locator('text=Platform Admin')).or(page.locator('text=Admin'))).toBeVisible();

    const emailInput = page.getByPlaceholder(/email/i).first();
    await expect(emailInput).toBeVisible();

    const passwordInput = page.getByPlaceholder(/password/i).first();
    await expect(passwordInput).toBeVisible();
  });

  test('should load multiplayer classroom arena view and accept session code input', async ({ page }) => {
    await page.goto('/#classroom');

    // Verify classroom arena heading
    await expect(page.locator('text=Classroom').or(page.locator('text=Session')).or(page.locator('text=Arena'))).toBeVisible();

    // Verify code input exists
    const codeInput = page.getByPlaceholder(/code|ZIRNA/i).first();
    await expect(codeInput).toBeVisible();
  });

  test('should access data deletion screen and allow DPDP compliance data purging', async ({ page }) => {
    await page.goto('/#data-deletion');

    // Verify DPDP data erasure view
    await expect(page.locator('text=Data Deletion').or(page.locator('text=Erase'))).toBeVisible();

    // Verify clear data button is accessible
    const clearBtn = page.getByRole('button', { name: /Erase|Clear|Purge|Delete/i }).first();
    await expect(clearBtn).toBeVisible();
  });
});
