import { expect, test } from '@playwright/test';

test('the web app loads and renders the shell', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Fortissimo' })).toBeVisible();
  await expect(page.getByText('Protocol v1')).toBeVisible();
  expect(errors).toEqual([]);
});
