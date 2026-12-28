import path from 'node:path';
import { expect, test as base, type Page } from '@playwright/test';

/** Every test also checks this: nothing in the console, and no request to a server that is not there */
const test = base.extend<{ expected: RegExp[] }>({
  // Console messages a test provokes on purpose
  expected: [[], { option: true }],
  page: async ({ page, baseURL, expected }, use) => {
    const problems: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && !expected.some((e) => e.test(message.text()))) problems.push(message.text());
    });
    page.on('pageerror', (error) => problems.push(String(error)));
    const known = /^\/(api\/(visit|geo)\?.*|(blue|green)(\/.*)?|assets\/.*|samples\/.*|favicon\.(svg|ico)|release-\w+\.gif|)$/;
    page.on('request', (request) => {
      const url = request.url();
      if (url.startsWith(baseURL!) && !known.test(url.slice(new URL(baseURL!).origin.length))) problems.push(`Request to ${url}`);
      if (/\/(api\/v1|demo\.json|geo\/|demo-storage)/.test(url)) problems.push(`Request to a missing server: ${url}`);
    });
    // OpenStreetMap is not there to be tested
    await page.context().route('https://tile.openstreetmap.org/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: TILE }));
    await page.context().route('**/api/geo?**', (route) => {
      const found = { lat: '19.0544', lon: '72.8293', display_name: 'Hill Road, Bandra West, Mumbai, India' };
      return route.fulfill({ json: new URL(route.request().url()).searchParams.has('q') ? [found] : found });
    });
    await use(page);
    expect(problems).toEqual([]);
  },
});
const TILE = '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>';

const enter = async (page: Page, version: string, who: 'citizen' | 'admin') => {
  await page.goto(`/${version}/`);
  await page.getByRole('button', { name: `Continue as ${who}` }).click();
  await expect(page.getByRole('heading', { name: who === 'admin' ? 'Admin Dashboard' : /Welcome back, / })).toBeVisible();
};
const press = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click();

for (const version of ['Blue', 'Green']) {
  test(`${version} opens from its card, and an inner page survives a reload`, async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('article', { name: version })).toContainText('Healthy');
    await page.getByRole('link', { name: `Open ${version}` }).click();
    await expect(page.getByRole('region', { name: 'Demo' })).toContainText(version);
    await press(page, 'Continue as citizen');
    await page.getByRole('link', { name: 'Complaints', exact: true }).click();
    await page.getByRole('link', { name: 'View →' }).first().click();
    const title = page.getByRole('heading', { name: /^Complaint #/ });
    const before = await title.textContent();
    await page.reload();
    await expect(title).toHaveText(before!);
    expect(new URL(page.url()).pathname).toMatch(new RegExp(`^/${version.toLowerCase()}/complaints/`));
  });
}

test('the versions differ in how a place is given', async ({ page }) => {
  await enter(page, 'blue', 'citizen');
  await page.goto('/blue/complaints/new');
  await expect(page.getByLabel('Latitude')).toBeVisible();
  await page.goto('/green/complaints/new'); // still signed in
  await expect(page.getByRole('region', { name: 'Map' })).toBeVisible();
  // Only the content scrolls, so the banner stays
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBe(0);
  await expect(page.getByLabel('Latitude')).toHaveCount(0);
});

test('a citizen files a complaint with a photo, an admin works on it, the citizen is told', async ({ page }) => {
  await enter(page, 'green', 'citizen');
  await page.goto('/green/complaints/new');
  await page.getByLabel('Category').selectOption('POTHOLE');
  await page.getByPlaceholder(/Describe the issue/).fill('Browser test: a deep pothole next to the bus stop.');
  await page.getByPlaceholder('Street, area or landmark').fill('Hill Road');
  await press(page, 'Search');
  await page.getByRole('list', { name: 'Places found' }).getByRole('button').click();
  await page.locator('#complaint-photos').setInputFiles(path.join(import.meta.dirname, '../../docs/images/complaint-photos.jpg'));
  await press(page, 'Submit Complaint');

  await expect(page.getByRole('heading', { name: /^Complaint #/ })).toBeVisible();
  await expect(page.getByText('Hill Road, Bandra West, Mumbai, India')).toBeVisible();
  await expect(page.getByText('Preparing photo…')).toBeVisible();
  const photo = page.getByRole('img', { name: 'Complaint attachment' });
  await expect(photo).toBeVisible({ timeout: 10_000 });
  expect(await photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const short = id.slice(0, 8).toUpperCase();

  await press(page, 'Logout');
  await press(page, 'Continue as admin');
  await page.getByRole('link', { name: 'Manage Complaints' }).first().click();
  const row = page.getByRole('row').filter({ hasText: short });
  await row.getByRole('button', { name: 'Assign' }).click();
  await page.getByLabel('Department').selectOption({ label: 'Roads & Infrastructure' });
  await page.getByRole('button', { name: 'Assign', exact: true }).last().click();
  await expect(row).toContainText('Roads & Infrastructure');
  await row.getByRole('button', { name: 'Change Status' }).click();
  await page.getByLabel('New Status').selectOption('IN_PROGRESS');
  await press(page, 'Update Status');
  await expect(row).toContainText('In Progress');

  await press(page, 'Logout');
  await expect(page.getByRole('button', { name: 'Continue as citizen' })).toBeVisible();
  await page.goto('/blue/'); // the other version sees the same data
  await press(page, 'Continue as citizen');
  await page.getByTitle('Notifications').click();
  await expect(page.getByText(`Complaint #${short} status updated`)).toBeVisible();
});

test('changes stay until the demo is reset', async ({ page }) => {
  await enter(page, 'green', 'admin');
  await page.goto('/green/admin/complaints');
  const row = page.getByRole('row').filter({ hasText: '#04DC96B8' });
  await row.getByRole('button', { name: 'Change Status' }).click();
  await page.getByLabel('New Status').selectOption('REJECTED');
  await press(page, 'Update Status');
  await expect(row).toContainText('Rejected');
  await page.reload();
  await expect(row).toContainText('Rejected');
  await press(page, 'Reset demo');
  await press(page, 'Continue as admin');
  await page.getByRole('link', { name: 'Manage Complaints' }).first().click();
  await expect(row).toContainText('Open');
});

test('works without browser storage', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new DOMException('blocked', 'SecurityError'); } });
  });
  await page.goto('/');
  await press(page, 'Release Green');
  await expect(page.getByRole('log')).toContainText('Green is released next to Blue');
  await enter(page, 'green', 'citizen');
  await page.getByRole('link', { name: 'Complaints', exact: true }).click();
  await expect(page.getByRole('link', { name: 'View →' })).toHaveCount(15);
});

test('unknown pages, and registration', async ({ page }) => {
  await page.goto('/green/nothing/here');
  await expect(page.getByText('Page not found')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Demo' })).toBeVisible();
  await page.goto('/green/register');
  await expect(page.getByRole('button', { name: 'Continue as citizen' })).toBeVisible();
});

const measured = async (page: Page) => {
  const text = await page.getByTestId('actual').textContent();
  const [, blue, green, failed] = /Blue (\d+) · Green (\d+) · (\d+) failed/.exec(text!)!.map(Number);
  return { blue, green, failed };
};
const sendVisitors = async (page: Page) => {
  const sent = page.getByRole('log').getByText(/^100 visitors/);
  const before = await sent.count();
  await press(page, 'Send 100 visitors');
  await expect(sent).toHaveCount(before + 1, { timeout: 20_000 });
  return measured(page);
};

test('blue-green: release, test, switch everyone, roll back', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Switch everyone' })).toBeDisabled();
  await press(page, 'Release Green');
  await expect(page.getByTestId('planned')).toHaveText('Blue 100% · Green 0%');
  expect(await sendVisitors(page)).toEqual({ blue: 100, green: 0, failed: 0 });
  await press(page, 'Test it');
  await expect(page.getByRole('log')).toContainText('Test passed: 10 of 10');
  await press(page, 'Switch everyone');
  await expect(page.getByTestId('planned')).toHaveText('Blue 0% · Green 100%');
  expect(await sendVisitors(page)).toEqual({ blue: 0, green: 100, failed: 0 });
  await press(page, 'Roll back');
  expect(await sendVisitors(page)).toEqual({ blue: 100, green: 0, failed: 0 });
});

test('canary: 10, 50, 100, roll back', async ({ page }) => {
  await page.goto('/');
  await page.getByText('Canary', { exact: true }).click();
  await press(page, '10% to Green');
  const few = await sendVisitors(page);
  expect(few.blue + few.green).toBe(100);
  expect(few.green).toBeLessThan(35); // one in a billion runs is unlucky enough
  await press(page, '50% to Green');
  const half = await sendVisitors(page);
  expect(half.green).toBeGreaterThan(20);
  expect(half.green).toBeLessThan(80);

  await press(page, '100% to Green');
  await expect(page.getByTestId('planned')).toHaveText('Blue 0% · Green 100%');
  await press(page, 'Roll back');
  await expect(page.getByTestId('planned')).toHaveText('Blue 100% · Green 0%');
});

test.describe('a broken version', () => {
  test.use({ expected: [/status of 500/] });
  for (const mode of ['Blue-green', 'Canary']) {
    test(`is taken back by itself (${mode})`, async ({ page }) => {
      await page.goto('/');
      await page.getByText(mode, { exact: true }).click();
      await press(page, 'Release a broken version');
      // It can be seen going wrong, before it is taken back
      await expect(page.getByRole('article', { name: 'Green' })).toContainText('Failing', { timeout: 20_000 });
      await expect(page.getByRole('status')).toContainText('Rolling back…');
      await expect(page.getByRole('log')).toContainText(/Error rate of Green \d+%, rolled back after \d+\.\d s\. \d+ of \d+ requests failed/, { timeout: 20_000 });
      await expect(page.getByTestId('planned')).toHaveText('Blue 100% · Green 0%');
      await expect(page.getByRole('article', { name: 'Green' })).toContainText('Healthy');
      await expect(page.getByRole('status')).toContainText('rolled back by itself. Everyone is on Blue again');
      expect((await measured(page)).failed).toBeGreaterThan(0);
      expect(await sendVisitors(page)).toEqual({ blue: 100, green: 0, failed: 0 });
    });
  }
});

test('the real system has its own tab', async ({ page }) => {
  await page.goto('/');
  const system = page.getByRole('heading', { name: 'The real system', exact: true });
  await expect(system).toBeHidden();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'The real system' }).click();
  await expect(system).toBeVisible();
  await expect(page.getByRole('button', { name: 'Release Green' })).toBeHidden();
  await page.reload();
  await expect(system).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Release Green' })).toBeVisible();
});

test('two visitors do not see each other', async ({ page, browser, baseURL }) => {
  await page.goto('/');
  await press(page, 'Release Green');
  await enter(page, 'green', 'citizen');
  const other = await (await browser.newContext({ baseURL })).newPage();
  await other.goto('/');
  await expect(other.getByRole('log')).toHaveText('');
  await other.goto('/green/');
  await expect(other.getByRole('button', { name: 'Continue as citizen' })).toBeVisible();
  await other.context().close();
});

test('the start page fits a laptop, and works with the keyboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Release a broken version' })).toBeInViewport({ ratio: 1 });
  const release = page.getByRole('button', { name: 'Release Green' });
  await release.focus();
  await page.keyboard.press('Enter');
  await expect(release).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Test it' })).toBeFocused();
  expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe('solid');
});
