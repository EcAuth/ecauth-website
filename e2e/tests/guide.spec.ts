import { expect, test } from '@playwright/test';

/**
 * 導入ガイド。画面の文言（ボタン名・メニュー名）はプラグインと申込画面の実物に合わせてあるので、
 * それらを変えたら content/guide*.md も直す。
 */
const pages = [
  { path: '/guide/', title: '導入ガイド — EcAuth', h1: '導入ガイド' },
  { path: '/guide/admin/', title: '管理者ログイン用の設定 — EcAuth 導入ガイド', h1: '管理者ログイン用の設定' },
  { path: '/guide/customer/', title: 'お客様ログイン用の設定 — EcAuth 導入ガイド', h1: 'お客様ログイン用の設定' },
  { path: '/guide/passkey/', title: 'パスキーの設定方法（お客様向け）', h1: 'パスキーの設定方法' },
];

test.describe('導入ガイド', () => {
  for (const p of pages) {
    test(`${p.path} が表示され、スマホ幅で横スクロールが出ない`, async ({ page }) => {
      await page.goto(p.path);
      await expect(page).toHaveTitle(p.title);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(p.h1);

      await page.setViewportSize({ width: 375, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    });
  }

  test('一覧から 3 つのガイドへ進める', async ({ page }) => {
    for (const [name, url] of [
      ['管理者ログイン用の設定', /\/guide\/admin\/$/],
      ['お客様ログイン用の設定', /\/guide\/customer\/$/],
      ['パスキーの設定方法（お客様向け）', /\/guide\/passkey\/$/],
    ] as const) {
      await page.goto('/guide/');
      await page.locator('.guide-card').filter({ has: page.locator('strong', { hasText: name }) }).click();
      await expect(page).toHaveURL(url);
    }
  });

  for (const name of ['メインメニュー', 'フッターメニュー']) {
    test(`${name}から導入ガイドへ遷移できる`, async ({ page }) => {
      await page.goto('/');
      await page.getByRole('navigation', { name }).getByRole('link', { name: '導入ガイド', exact: true }).click();
      await expect(page).toHaveURL(/\/guide\/$/);
    });
  }

  test('トップの「ご利用の流れ」から導入ガイドへ遷移できる', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('link', { name: '導入ガイドで手順をくわしく見る' }).click();
    await expect(page).toHaveURL(/\/guide\/$/);
  });

  test('印刷ではヘッダー・フッター・印刷ボタンを出さない', async ({ page }) => {
    await page.goto('/guide/admin/');
    await expect(page.getByRole('button', { name: 'このページを印刷する（A4）' })).toBeVisible();

    await page.emulateMedia({ media: 'print' });
    for (const selector of ['.site-header', '.site-footer', '.guide-tools', '.guide-crumbs']) {
      await expect(page.locator(selector)).toBeHidden();
    }
    await expect(page.locator('.guide-print-footer')).toBeVisible();
  });

  test('お客様に配る案内には、EcAuth の申込や問い合わせの案内を出さない', async ({ page }) => {
    await page.goto('/guide/passkey/');
    const guide = page.locator('article.guide');
    await expect(guide.getByRole('link')).toHaveCount(1); // 現在位置の「導入ガイド」だけ
    await expect(guide.locator('.guide-help')).toHaveCount(0);
  });

  test('お客様に配る案内は A4 1 枚に収まる', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'page.pdf は Chromium だけ');
    await page.goto('/guide/passkey/');
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g)).toHaveLength(1);
  });
});
