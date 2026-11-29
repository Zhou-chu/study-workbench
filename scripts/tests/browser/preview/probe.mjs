import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = new URL(process.argv[2]).origin;
assert.equal(new URL(origin).hostname, '127.0.0.1', 'probe only a local static artifact');
const browser = await chromium.launch({ headless: true, ...(process.env.PREVIEW_CHROMIUM ? { executablePath: process.env.PREVIEW_CHROMIUM } : {}) });
const receipt = [];
try {
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    try {
      const errors = [], requests = [];
      page.on('pageerror', error => errors.push(String(error)));
      page.on('request', request => requests.push({ method: request.method(), url: request.url(), type: request.resourceType() }));
      await page.goto(origin, { waitUntil: 'networkidle' });
      await page.locator('.workspace-layout').waitFor();
      assert.match(await page.getByRole('status').first().innerText(), /合成数据/);
      const question = page.locator('textarea#question');
      await question.fill('这是仅在预览中保留的草稿');
      await page.locator('.section-navigation button').nth(0).click();
      await page.locator('.source-read').click();
      await page.locator('.workspace-reader').waitFor({ state: 'visible' });
      assert.equal((await page.locator('.reader-document').innerText()).match(/反馈系统/g)?.length, 14);
      await page.locator('.workspace-reader .panel-heading button').click();
      await page.locator('.workspace-reader').waitFor({ state: 'hidden' });
      await page.locator('.section-navigation button').nth(1).click();
      assert.equal(await question.inputValue(), '这是仅在预览中保留的草稿');
      assert.equal(await page.locator('.composer-footer button').isDisabled(), true);
      await page.locator('.theme-control button').nth(1).click();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await page.locator('.header-tools a').click();
      await page.getByRole('heading', { name: '仅供界面审查 / UI review only' }).waitFor();
      await page.getByRole('link', { name: '返回合成工作区 / Return to sample workspace' }).click();
      await page.locator('.workspace-layout').waitFor();
      assert.deepEqual(errors, []);
      assert.ok(requests.every(({ method, url, type }) =>
        method === 'GET' && new URL(url).origin === origin &&
        ['document', 'stylesheet', 'script', 'font', 'image'].includes(type)
      ), 'preview must use same-origin static resources only');
      receipt.push({ width, height, sourceRead: true, draftRetained: true, theme: 'dark', staticRequests: requests.length });
    } finally { await page.close(); }
  }
  console.log(JSON.stringify({ status: 'PASS', scope: 'synthetic static UI only', viewports: receipt }));
} finally { await browser.close(); }
