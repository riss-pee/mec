import { test, expect, type Page } from '@playwright/test';

async function openGamesStudio(page: Page) {
  await page.getByRole('button', { name: /Open Games Studio/i }).first().click();
  await expect(page.getByRole('heading', { name: /Featured STEM Modules/i })).toBeVisible();
}

test.describe('Zirna STEM Studio Hub (MEC Layout) & Navigation Suite', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        'zirna_storage_consent_v1',
        JSON.stringify({ essential: true, functional: true, analytics: false, hasConsented: true, timestamp: Date.now() })
      );
    });
  });

  test('should load the Hub and browse all 7 modules in Games Studio', async ({ page }) => {
    await page.goto('/');

    // Check main title is visible
    await expect(page.locator('h1')).toBeVisible();

    // Check MEC navbar brand
    await expect(page.locator('nav').first()).toContainText('ZIRNA STEM STUDIO');

    await openGamesStudio(page);
    await expect(page.locator('h2')).toHaveCount(7);
  });

  test('should filter modules by category and search keyword', async ({ page }) => {
    await page.goto('/');
    await openGamesStudio(page);

    // Filter by Fractions
    await page.getByRole('button', { name: 'Fractions', exact: true }).click();
    const fractionCards = page.locator('h2:has-text("Fraction")');
    await expect(fractionCards).toHaveCount(2);

    // Switch back to All Modules before searching
    await page.getByRole('button', { name: 'All Games', exact: true }).click();

    // Search filter for optics
    const searchInput = page.getByPlaceholder('Search modules...');
    await searchInput.fill('optics');
    await expect(page.locator('h2:has-text("Ray Tracing Optics Lab")')).toBeVisible();
  });

  test('should navigate into a module and return to Games Studio', async ({ page }) => {
    await page.goto('/');
    await openGamesStudio(page);

    // Launch the first game
    await page.getByText('Play Game').first().click();

    // Verify module wrapper header is visible
    await expect(page.locator('header').getByRole('button', { name: /Games Studio/i })).toBeVisible();

    // Click Back to Games Studio
    await page.locator('header').getByRole('button', { name: /Games Studio/i }).click();

    // Verify back in Games Studio
    await expect(page.getByRole('heading', { name: /Featured STEM Modules/i })).toBeVisible();
  });

  test('should toggle command palette and jump to module', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('h1')).toBeVisible();

    // Open search launcher via keyboard shortcut Control+K
    await page.keyboard.press('Control+k');

    // Search for abacus
    const searchInput = page.getByPlaceholder('Search games, concepts, topics');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('abacus');

    // Click abacus result inside command palette modal
    await page.locator('.max-h-80 button').filter({ hasText: 'Interactive Abacus Studio' }).click();

    // Verify Abacus module is active in the top header
    await expect(page.locator('header').getByText('Interactive Abacus Studio')).toBeVisible();
  });
});
