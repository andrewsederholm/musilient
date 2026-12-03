import { test, expect } from '@playwright/test';
import { login, PW } from './helpers';
import { codeAt, stepNow } from '../server/src/totp';

// Two-step sign-in, on an account of its own (the shared admin must stay
// password-only for the other flows): turn it on in Settings with the setup
// key, keep the recovery codes, then sign in again with the code step.
test('two-step sign-in: set up in Settings, then sign in with a code', async ({ page, browser }, info) => {
  const user = `tfa-${info.project.name}-${Date.now() % 100000}`, pw = 'two step password 1';
  await login(page);
  const admin = (await (await page.request.post('/api/auth/login', { data: { username: 'admin', password: PW } })).json()).token;
  const invite = (await (await page.request.post('/api/invites', { headers: { authorization: `Bearer ${admin}` } })).json()).code;
  expect((await page.request.post('/api/auth/register', { data: { invite, username: user, password: pw } })).ok()).toBeTruthy();

  const ctx = await browser.newContext({ viewport: page.viewportSize() || undefined, isMobile: info.project.name === 'phone', hasTouch: info.project.name === 'phone' });
  const p = await ctx.newPage();
  const signIn = async () => {
    await p.goto('/');
    const inputs = p.locator('.login input');
    await inputs.nth(0).fill(user); await inputs.nth(1).fill(pw);
    await p.locator('.login .primary').click();
  };
  await signIn();
  await expect(p.locator('.tabbar, .sidebar, .shell').first()).toBeVisible({ timeout: 20000 });
  await p.locator('.navbar-right .avatar').click();
  await p.locator('.avatarmenu button', { hasText: 'Settings' }).click();

  const section = p.locator('.twofactor');
  await expect(section).toContainText('Off.');
  await section.getByRole('button', { name: 'Turn on' }).click();
  await section.locator('input[type=password]').fill('wrong password');
  await section.getByRole('button', { name: 'Continue' }).click();
  await expect(section.locator('.banner.error')).toContainText('wrong password');
  await expect(p.locator('.login')).toHaveCount(0); // a wrong password here does not sign you out
  await section.locator('input[type=password]').fill(pw);
  await section.getByRole('button', { name: 'Continue' }).click();

  await expect(section.locator('.twofactor-qr')).toBeVisible();
  const secret = (await section.locator('.twofactor-key code').innerText()).replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await p.screenshot({ path: info.outputPath('setup.png'), fullPage: false });
  await section.locator('.twofactor-code').fill(codeAt(secret, stepNow()));
  await section.getByRole('button', { name: 'Turn on' }).click();

  const codes = section.locator('.twofactor-codes code');
  await expect(codes).toHaveCount(10);
  const recovery = await codes.first().innerText();
  await p.screenshot({ path: info.outputPath('codes.png') });
  await section.getByRole('button', { name: 'I’ve saved them' }).click();
  await expect(section).toContainText('On.');
  await expect(section).toContainText('10 recovery codes left');

  // Signed out: the password now leads to the code step.
  await p.evaluate(() => localStorage.clear());
  await signIn();
  await expect(p.locator('.login h1')).toHaveText('Two-step sign-in');
  await p.locator('.login input').fill('000000' === codeAt(secret, stepNow()) ? '111111' : '000000');
  await p.locator('.login .primary').click();
  await expect(p.locator('.login .banner.error')).toContainText('wrong code');
  await p.screenshot({ path: info.outputPath('code-step.png') });
  await p.locator('.login input').fill(recovery);
  await p.locator('.login .primary').click();
  await expect(p.locator('.tabbar, .sidebar, .shell').first()).toBeVisible({ timeout: 20000 });
  await ctx.close();
});
