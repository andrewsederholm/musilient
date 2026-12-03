import { test, expect } from '@playwright/test';
import { login, PW } from './helpers';

// Settings › Account email: an admin changes their own, with the password.
test('an admin changes their account email in Settings', async ({ page }, info) => {
  test.skip(info.project.name !== 'chromium', 'one layout is enough');
  await login(page);
  await page.locator('.navbar-right .avatar').click();
  await page.locator('.avatarmenu button', { hasText: 'Settings' }).click();
  const section = page.locator('.settings-section', { has: page.locator('h2', { hasText: 'Account email' }) });
  await expect(section).toContainText('No email set');
  await section.getByRole('button', { name: 'Add email' }).click();
  await section.locator('input[type=email]').fill('owner@example.com');
  await section.locator('input[type=password]').fill('wrong password');
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section.locator('.banner.error')).toContainText('wrong password');
  await expect(page.locator('.login')).toHaveCount(0);
  await section.locator('input[type=password]').fill(PW);
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section).toContainText('owner@example.com');
  await page.screenshot({ path: info.outputPath('email.png') });
  // Back to none, for the flows after this one.
  await section.getByRole('button', { name: 'Change' }).click();
  await section.locator('input[type=email]').fill('');
  await section.locator('input[type=password]').fill(PW);
  await section.getByRole('button', { name: 'Save' }).click();
  await expect(section).toContainText('No email set');
});
