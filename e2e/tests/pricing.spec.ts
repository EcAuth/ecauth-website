import { expect, test } from '@playwright/test';

/** 料金ページ。金額の正本は EcAuthDocs の requirements.md §5.1（EcAuthDocs#119）。 */
test.describe('料金ページ', () => {
  test('管理者ログインとお客様ログインの無料枠と月額の例が載っている', async ({ page }) => {
    await page.goto('/pricing/');

    await expect(page).toHaveTitle('料金 — EcAuth');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('料金');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /^EcAuth の料金。/);

    const b2b = page.getByRole('region', { name: '管理者ログイン' });
    await expect(b2b).toContainText('月 5 人まで無料');
    await expect(b2b).toContainText('1 人あたり月額 110 円（税込）');
    await expect(b2b.locator('tbody tr')).toHaveText([
      /^5 人\s*0 円$/, /^6 人\s*110 円$/, /^10 人\s*550 円$/, /^20 人\s*1,650 円$/, /^30 人\s*2,750 円$/,
    ]);

    const b2c = page.getByRole('region', { name: 'お客様ログイン' });
    await expect(b2c).toContainText('月 50 人まで無料');
    await expect(b2c.locator('tbody tr')).toHaveText([
      /^50 人\s*0 円$/, /^100 人\s*1,100 円$/, /^500 人\s*9,900 円$/,
      /^1,000 人\s*20,900 円$/, /^5,000 人\s*86,900 円$/, /^10,000 人\s*141,900 円$/,
    ]);
  });

  test('特商法表記の販売価格が料金ページと食い違わない', async ({ page }) => {
    await page.goto('/pricing/');
    const examples = await page.getByRole('region', { name: 'お客様ログイン' }).locator('tbody tr').evaluateAll(
      (rows) => rows.slice(1).map((r) => Array.from(r.children, (c) => c.textContent).join(' ')),
    );
    expect(examples).toHaveLength(5);

    await page.goto('/tradelaw/');
    const price = page.getByRole('row', { name: /^販売価格/ });
    await expect(price).toContainText('5 人まで無料。6 人目以降は 1 人あたり月額 110 円（税込）');
    await expect(price).toContainText('50 人まで無料');
    for (const example of examples) {
      await expect(price).toContainText(example);
    }
  });

  for (const name of ['メインメニュー', 'フッターメニュー']) {
    test(`${name}から料金ページへ遷移できる`, async ({ page }) => {
      await page.goto('/');
      await page.getByRole('navigation', { name }).getByRole('link', { name: '料金', exact: true }).click();
      await expect(page).toHaveURL(/\/pricing\/$/);
    });
  }

  test('スマホ幅で横スクロールが出ない', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto('/pricing/');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });
});
