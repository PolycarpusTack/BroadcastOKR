import { test, expect } from '@playwright/test';

// r1-findings #41 on the local rig: a deep link opened without a session survives
// the real Keycloak round trip. The hash never reaches the server, so the app keeps
// it in sessionStorage before the redirect and goes back to it once the session
// resolves — instead of landing on the dashboard.

const OWNER = { user: process.env.RIG_OWNER_USER || 'owner', pass: process.env.RIG_OWNER_PASS || 'owner' };

test('a deep link opened without a session lands on that page after SSO sign-in', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('brokr.setupWizard.v1', JSON.stringify({ dismissedAt: '2026-11-26' })));
  try {
    await page.goto('/#/tasks');
    await page.getByRole('button', { name: 'Sign in with SSO' }).click();
    await page.locator('#username').fill(OWNER.user);
    await page.locator('#password').fill(OWNER.pass);
    await page.locator('#kc-login').click();
    await page.waitForURL((u) => !u.href.includes('/realms/'));

    await expect(page).toHaveURL(/#\/tasks$/);
    // and it stays there: the root route's redirect to the dashboard must not win late
    await expect(page.getByRole('status', { name: 'Bridge connected' })).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(page).toHaveURL(/#\/tasks$/);
    expect(await page.evaluate(() => sessionStorage.getItem('brokr.returnTo'))).toBeNull();
  } finally {
    await ctx.close();
  }
});

test('a plain sign-in still lands on the dashboard', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('brokr.setupWizard.v1', JSON.stringify({ dismissedAt: '2026-11-26' })));
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in with SSO' }).click();
    await page.locator('#username').fill(OWNER.user);
    await page.locator('#password').fill(OWNER.pass);
    await page.locator('#kc-login').click();
    await page.waitForURL((u) => !u.href.includes('/realms/'));
    await expect(page).toHaveURL(/#\/dashboard$/);
  } finally {
    await ctx.close();
  }
});
