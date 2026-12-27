import { test, expect } from '@playwright/test';

test.describe('Home, Games Studio, Course Library, and Auth UI', () => {
  test('home page hides featured modules & dock, shows hero picture, and opens retro Games Studio', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await expect(page.getByRole('heading', { name: /Empowering Your Educational Journey/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Hero slide 1: Games Studio/i })).toBeVisible();
    await expect(page.locator('nav.retro-dock')).toHaveCount(0);
    await expect(page.getByText('For Groups')).toHaveCount(0);
    await expect(page.getByText('Key supporters')).toHaveCount(0);

    await page.getByRole('button', { name: /Open Games Studio/i }).first().click();
    await expect(page.getByRole('heading', { name: /Featured STEM Modules/i })).toBeVisible();
    await expect(page.locator('nav.retro-dock')).toHaveCount(1);

    // Keyboard [1] launches MOD 01 and Games Studio button returns to #games
    await page.keyboard.press('1');
    await expect(page.getByText('MOD 01')).toBeVisible();
    await expect(page.locator('footer')).toHaveCount(0);

    await page.getByRole('button', { name: /Games Studio/i }).first().click();
    await expect(page.getByRole('heading', { name: /Featured STEM Modules/i })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('Course Library displays demo video lecture and modern AuthModal opens cleanly', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/#courses');
    await expect(page.getByRole('heading', { name: /Course Library/i })).toBeVisible();
    await expect(page.locator('video[src="/videos/demo-lecture.webm"]')).toBeVisible();

    await page.goto('/');
    await page.getByRole('button', { name: /Sign Up/i }).first().click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.locator('#auth-modal-title')).toHaveText(/Create your account/i);
    expect(errors).toEqual([]);
  });
});
