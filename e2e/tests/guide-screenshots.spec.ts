import { test, expect } from '@playwright/test';
import path from 'node:path';
import { AT_KEY, installApiMock, seedSession } from './helpers/mock';

/**
 * 導入ガイドに載せる、申込フォームとマイページのスクリーンショットを撮り直す。
 * ふだんの E2E では動かさない。画面を変えたときに次で撮り直してコミットする:
 *
 *   GUIDE_SHOTS=1 pnpm exec playwright test tests/guide-screenshots.spec.ts
 *
 * マイページは API をスタブしてダミーの値を出す。実在の Client ID / Client Secret は写さない。
 * EC-CUBE 側の画面（static/images/guide/eccube*-*.png）は、各プラグインのリポジトリで撮る。
 */
const OUT = path.join(__dirname, '..', '..', 'static', 'images', 'guide');

test.describe('導入ガイドのスクリーンショット', () => {
  test.skip(!process.env.GUIDE_SHOTS, 'GUIDE_SHOTS=1 のときだけ撮る');
  test.use({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 2, colorScheme: 'light' });

  test('申込フォーム', async ({ page }) => {
    await page.goto('/signup/');
    await page.locator('#email').fill('you@example.com');
    await page.locator('#org').fill('サンプル株式会社');
    await page.locator('#contact').fill('山田 太郎');
    await page.locator('#prod').fill('https://www.example.jp');
    await page.locator('#prod').blur();
    await page.locator('.contact-fab').evaluate((el) => el.remove());
    await page.locator('.app-card').first().screenshot({ path: path.join(OUT, 'signup-form.png') });
  });

  test('マイページのサイト一覧', async ({ page }) => {
    const mock = await installApiMock(page);
    await seedSession(page, { [AT_KEY]: 'guide-screenshot-token' });
    mock.on('/v1/account/billing', { status: 404, body: { error: 'not_found' } });
    mock.on('/v1/account/organizations', {
      status: 200,
      body: {
        max_sites: 10,
        production_site_count: 1,
        organizations: [
          {
            id: 101,
            code: 'example-jp',
            name: 'サンプル株式会社',
            is_sandbox: false,
            parent_organization_id: null,
            role: 'owner',
            created_at: '2026-01-01T00:00:00+00:00',
            clients: [
              {
                id: 11,
                client_id: 'ec-example-jp-0123456789abcdef0123456789abcdef',
                has_secret: true,
                app_name: 'サンプル株式会社',
                subject_type: 'b2b',
                customer_client_id: 12,
                can_add_customer_client: false,
                redirect_uris: ['https://www.example.jp/ecauth/callback'],
                allowed_rp_ids: ['www.example.jp', 'example.jp'],
              },
              {
                id: 12,
                client_id: 'ec-example-jp-front-fedcba9876543210fedcba9876543210',
                has_secret: true,
                app_name: 'サンプル株式会社',
                subject_type: 'b2c',
                customer_client_id: null,
                can_add_customer_client: false,
                redirect_uris: ['https://www.example.jp/ecauth/callback'],
                allowed_rp_ids: ['www.example.jp', 'example.jp'],
              },
            ],
          },
        ],
      },
    });

    await page.goto('/mypage/');
    await expect(page.locator('#app-view')).toBeVisible();
    await page.locator('.contact-fab').evaluate((el) => el.remove());
    await page.locator('#app-view .app-card').first().screenshot({ path: path.join(OUT, 'mypage-sites.png') });
  });
});
