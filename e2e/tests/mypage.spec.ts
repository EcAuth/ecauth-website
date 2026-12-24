import { test, expect, Locator, Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import {
  ADMIN_CLIENT_ID,
  API_BASE,
  AT_KEY,
  ApiMock,
  MockHandler,
  MockResponse,
  REDIRECT_URI,
  RecordedRequest,
  SECRET_MASK,
  SITE_BASE,
  STATE_KEY,
  VERIFIER_KEY,
  authorizationOf,
  installApiMock,
  readSession,
  seedSession,
  stubAccountsPages,
} from './helpers/mock';

/**
 * マイページ（/mypage/）。OAuth2(PKCE) public client として accounts の認証へ誘導し、
 * 認証済なら GET {apiBaseUrl}/v1/account/organizations の結果を表示する。
 *
 * 画面の単位は**サイト（Organization）**。1 カード = 1 サイトで、カード内にそのサイトの
 * Client（EC-CUBE / WordPress など、1 件以上）がぶら下がる。検証対象は static/js/mypage.js。
 *
 * とくに以下は設計上の要なのでテストで固定する:
 *   - client_secret は一覧 API では返らず（has_secret のみ）、ユーザーが「表示」/「コピー」を
 *     押したときだけ POST .../secret/reveal で 1 件ずつ取得する（XSS 時の被害を 1 Client に限定）
 *   - サイト追加は本番の登録上限（max_sites）と「本番 1 件につきテスト 1 件」に縛られる。
 *     送って 422 を受けてから気づくのではなく、選ぶ前に理由を出す
 *   - サイト削除は取り消せない。消えるサイトを列挙した確認ブロックを挟む
 */
const ORGANIZATIONS_PATH = '/v1/account/organizations';
const deletePath = (orgId: number) => `/v1/account/organizations/${orgId}/delete`;
/** 既存サイトへの Client 追加（EcAuthDocs#121 項目 3）。 */
const clientsPath = (orgId: number) => `/v1/account/organizations/${orgId}/clients`;
/** 管理者ログイン用に対応する、お客様ログイン用の Client の追加（EcAuth#603）。 */
const customerClientPath = (id: number) => `/v1/account/clients/${id}/customer-client`;
const revealPath = (id: number) => `/v1/account/clients/${id}/secret/reveal`;
const regeneratePath = (id: number) => `/v1/account/clients/${id}/secret`;
const redirectUrisPath = (id: number) => `/v1/account/clients/${id}/redirect-uris`;
const allowedRpIdsPath = (id: number) => `/v1/account/clients/${id}/allowed-rp-ids`;
/** お支払い（EcAuthDocs#119）。クエリ（refresh=1）は ApiMock のパス照合に含まれない。 */
const BILLING_PATH = '/v1/account/billing';
const CHECKOUT_PATH = '/v1/account/billing/checkout';
const PORTAL_PATH = '/v1/account/billing/portal';

/** Organization.Id。カードの data-org-id と、削除・親指定の API パスに使う。 */
const PROD_ORG_ID = 101;
const SANDBOX_ORG_ID = 102;
const ADDED_ORG_ID = 103;
/** Client.Id。secret / redirect_uri / RP ID の API パスに使う。 */
const PROD_ID = 11;
const SANDBOX_ID = 12;

const ACCESS_TOKEN = 'account-access-token';

interface MockClient {
  id: number;
  client_id: string;
  has_secret: boolean;
  app_name?: string;
  /** b2b = 管理者ログイン用、b2c = お客様ログイン用。旧 API は返さない。 */
  subject_type?: 'b2b' | 'b2c';
  customer_client_id?: number | null;
  can_add_customer_client?: boolean;
  redirect_uris: string[];
  allowed_rp_ids: string[];
}

interface MockOrganization {
  id: number;
  code: string;
  name: string;
  is_sandbox: boolean;
  parent_organization_id: number | null;
  role: string;
  created_at: string;
  clients: MockClient[];
}

function client(overrides: Partial<MockClient> & Pick<MockClient, 'id' | 'client_id'>): MockClient {
  return {
    has_secret: true,
    redirect_uris: [],
    allowed_rp_ids: [],
    ...overrides,
  };
}

function organization(
  overrides: Partial<MockOrganization> & Pick<MockOrganization, 'id' | 'code'>
): MockOrganization {
  return {
    // 実サーバは本番もテストも同じ組織名（申込時の組織名 / アカウントの表示名）を入れる。
    // 画面上の区別はバッジと組織コードで付く。
    name: 'サンプル株式会社',
    is_sandbox: false,
    parent_organization_id: null,
    role: 'owner',
    created_at: '2026-01-01T00:00:00+00:00',
    clients: [],
    ...overrides,
  };
}

const PROD_ORG = organization({
  id: PROD_ORG_ID,
  code: 'shop-example-com',
  clients: [
    client({
      id: PROD_ID,
      client_id: 'prod-client-id',
      app_name: '本番サイト',
      redirect_uris: ['https://shop.example.com/admin/ecauth/callback'],
      allowed_rp_ids: ['shop.example.com'],
    }),
  ],
});

const SANDBOX_ORG = organization({
  id: SANDBOX_ORG_ID,
  code: 'stg-shop-example-com',
  is_sandbox: true,
  parent_organization_id: PROD_ORG_ID,
  clients: [client({ id: SANDBOX_ID, client_id: 'sandbox-client-id', app_name: 'テストサイト' })],
});

/**
 * GET /v1/account/organizations のレスポンス。production_site_count は本番サイト配下の Client 数
 * （EcAuthDocs#121 項目 3。mypage.js は自前で数えるが、実サーバと同じ値を入れておく）。
 */
function listBody(organizations: MockOrganization[], maxSites = 10) {
  return {
    organizations,
    max_sites: maxSites,
    production_site_count: organizations
      .filter((o) => !o.is_sandbox)
      .reduce((sum, o) => sum + o.clients.length, 0),
  };
}

const DEFAULT_BODY = listBody([PROD_ORG, SANDBOX_ORG]);

/**
 * 一覧（GET）とサイト追加（POST）は**同じパス**で、ApiMock はパスだけでマッチする。
 * ここでメソッドを振り分ける。
 *
 * list に関数を渡すと呼び出しごとに評価されるので、追加・削除の後に別の一覧を返せる。
 * create を渡さなかったテストで POST が飛んだら 599 を返し、取りこぼさず画面に出す。
 */
function stubOrganizations(list: MockResponse | (() => MockResponse), create?: MockHandler): void {
  mock.on(ORGANIZATIONS_PATH, async (req) => {
    if (req.method === 'POST') {
      return create ? create(req) : { status: 599, body: { error: 'unexpected_post' } };
    }
    return typeof list === 'function' ? list() : list;
  });
}

/** 既定の一覧（本番 1 + テスト 1）を返すだけのスタブ。 */
function stubDefaultList(): void {
  stubOrganizations({ status: 200, body: DEFAULT_BODY });
}

function listCalls(): RecordedRequest[] {
  return mock.callsTo(ORGANIZATIONS_PATH).filter((c) => c.method === 'GET');
}

function createCalls(): RecordedRequest[] {
  return mock.callsTo(ORGANIZATIONS_PATH).filter((c) => c.method === 'POST');
}

/** サイトカードは Organization.Id で引く（組織名は本番・テストで同じになりうるため）。 */
function itemOf(page: Page, orgId: number): Locator {
  return page.locator(`.client-item[data-org-id="${orgId}"]`);
}

/** Client カード内の設定セクション（details）。data-section は mypage.js の SECTIONS[].key。 */
function sectionOf(item: Locator, key: 'redirect_uris' | 'allowed_rp_ids'): Locator {
  return item.locator(`.ci-settings[data-section="${key}"]`);
}

/** 畳まれている設定セクションを開いて返す。 */
async function openSection(item: Locator, key: 'redirect_uris' | 'allowed_rp_ids'): Promise<Locator> {
  const section = sectionOf(item, key);
  await section.locator('summary').click();
  await expect(section.locator('.row-list')).toBeVisible();
  return section;
}

/** 設定セクションの入力欄の値を表示順に取り出す。 */
function inputValuesOf(section: Locator): Promise<string[]> {
  return section.locator('.row-input').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
}
function secretRowOf(item: Locator): Locator {
  return item.locator('.secret-row').filter({ hasText: 'Client Secret' });
}
function idRowOf(item: Locator): Locator {
  return item.locator('.secret-row').filter({ hasText: 'Client ID' });
}
/** カード内のサイト削除の確認ブロック。 */
function confirmOf(item: Locator): Locator {
  return item.locator('.site-confirm');
}

/** RFC 7636: BASE64URL(SHA256(ASCII(code_verifier))) */
function s256(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url');
}

let mock: ApiMock;

test.beforeEach(async ({ page }) => {
  mock = await installApiMock(page);
});

test.afterEach(async () => {
  expect(mock.unhandled).toEqual([]);
});

test.describe('未認証', () => {
  test('トークンが無ければ API を呼ばずログイン導線を表示する', async ({ page }) => {
    stubDefaultList();

    await page.goto('/mypage/');

    await expect(page.locator('#login-view')).toBeVisible();
    await expect(page.locator('#app-view')).toBeHidden();
    await expect(page.locator('#loading')).toBeHidden();
    expect(mock.countTo(ORGANIZATIONS_PATH)).toBe(0);
  });

  test('ログイン開始で PKCE を生成し、accounts の認証ページへ正しいパラメータで遷移する', async ({ page }) => {
    await stubAccountsPages(page);

    await page.goto('/mypage/');
    await page.click('#login-btn');
    await page.waitForURL(/\/passkey\/authenticate/);

    const url = new URL(page.url());
    expect(url.origin).toBe(API_BASE);
    expect(url.pathname).toBe('/passkey/authenticate');
    expect(url.searchParams.get('client_id')).toBe(ADMIN_CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('frontend_origin')).toBe(SITE_BASE);

    // sessionStorage は ec-auth.io オリジンに紐づくため、同じタブで元のオリジンへ戻ってから読む。
    await page.goto('/mypage/');

    // 保存した verifier と URL の challenge が RFC 7636 の関係にあること
    const verifier = await readSession(page, VERIFIER_KEY);
    const state = await readSession(page, STATE_KEY);
    expect(verifier).toBeTruthy();
    expect(verifier!.length).toBeGreaterThanOrEqual(43);
    expect(url.searchParams.get('code_challenge')).toBe(s256(verifier!));
    // state は callback で突き合わせるため保存され、URL にも載る
    expect(state).toBeTruthy();
    expect(url.searchParams.get('state')).toBe(state);
  });

  test('「パスキーが使えない方はこちら」はリカバリ導線へ送る', async ({ page }) => {
    await page.goto('/mypage/');
    await page.click('#login-view >> text=パスキーが使えない方はこちら');
    await expect(page).toHaveURL(/\/signin\/$/);
  });
});

test.describe('認証済', () => {
  test.beforeEach(async ({ page }) => {
    await seedSession(page, { [AT_KEY]: ACCESS_TOKEN });
    // マイページは一覧と並行して課金 API も呼ぶ。課金を扱わないテストでは無効（404 = カード非表示）にしておく。
    mock.on(BILLING_PATH, { status: 404, body: { error: 'not_found' } });
  });

  test('アクセストークンを Bearer で送り、サイト一覧を表示する', async ({ page }) => {
    stubDefaultList();

    await page.goto('/mypage/');

    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#login-view')).toBeHidden();
    await expect(page.locator('#loading')).toBeHidden();

    expect(authorizationOf(mock.lastCallTo(ORGANIZATIONS_PATH)!)).toBe(`Bearer ${ACCESS_TOKEN}`);
    await expect(page.locator('.client-item')).toHaveCount(2);

    const prod = itemOf(page, PROD_ORG_ID);
    await expect(prod.locator('.obadge')).toHaveText('本番');
    await expect(prod.locator('.obadge')).toHaveClass(/prod/);
    // 見出しは組織コード（= 接続先ホスト名）。組織名はアカウント内の全サイトで同じ値に
    // なるため、サイトの識別には使えない。
    await expect(prod.locator('.ci-code')).toHaveText('shop-example-com');
    await expect(prod.locator('.ci-owner')).toHaveText('サンプル株式会社');
    await expect(idRowOf(prod).locator('code')).toHaveText('prod-client-id');

    const sandbox = itemOf(page, SANDBOX_ORG_ID);
    await expect(sandbox.locator('.obadge')).toHaveText('テスト');
    await expect(sandbox.locator('.obadge')).toHaveClass(/sand/);
    await expect(sandbox.locator('.ci-code')).toHaveText('stg-shop-example-com');
    await expect(idRowOf(sandbox).locator('code')).toHaveText('sandbox-client-id');
  });

  test('テストサイトは紐づく本番サイトの直後に、従属を示して並べる', async ({ page }) => {
    // API は id 昇順で返すため、あとから足したテストサイトは親から離れた位置に来る。
    // 並べ直さないとどのテストがどの本番のものか読み取れない。
    const secondProd = organization({ id: 201, code: 'second-example-com' });
    const firstSandbox = organization({
      id: 202,
      code: 'stg-shop-example-com',
      is_sandbox: true,
      parent_organization_id: PROD_ORG_ID,
    });
    stubOrganizations({ status: 200, body: listBody([PROD_ORG, secondProd, firstSandbox]) });

    await page.goto('/mypage/');

    await expect(page.locator('.client-item')).toHaveCount(3);
    expect(
      await page.locator('.client-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-org-id')))
    ).toEqual([String(PROD_ORG_ID), '202', '201']);

    const sandbox = itemOf(page, 202);
    await expect(sandbox).toHaveClass(/child/);
    await expect(sandbox.locator('.ci-parent')).toContainText('shop-example-com');
    // 本番サイトのカードには従属の表記を出さない。
    await expect(itemOf(page, PROD_ORG_ID).locator('.ci-parent')).toHaveCount(0);
  });

  test('親が一覧に無いテストサイトも隠さず表示する', async ({ page }) => {
    // 本番を削除すればテストもカセード削除されるので本来生まれないが、
    // 隠すと利用者が消す手段を失うため、末尾に出して削除できるようにする。
    const orphan = organization({
      id: 301,
      code: 'orphan-example-com',
      is_sandbox: true,
      parent_organization_id: 999,
    });
    stubOrganizations({ status: 200, body: listBody([PROD_ORG, orphan]) });

    await page.goto('/mypage/');

    await expect(page.locator('.client-item')).toHaveCount(2);
    await expect(itemOf(page, 301)).toBeVisible();
    await expect(itemOf(page, 301).locator('.ci-parent')).toHaveCount(0);
    await expect(itemOf(page, 301).getByRole('button', { name: /削除/ })).toBeEnabled();
  });

  test('client_secret は一覧では取得せず、既定でマスク表示する', async ({ page }) => {
    stubDefaultList();

    await page.goto('/mypage/');
    await expect(page.locator('.client-item')).toHaveCount(2);

    await expect(secretRowOf(itemOf(page, PROD_ORG_ID)).locator('code')).toHaveText(SECRET_MASK);
    await expect(secretRowOf(itemOf(page, SANDBOX_ORG_ID)).locator('code')).toHaveText(SECRET_MASK);
    // 表示操作をしていない限り reveal は呼ばれない
    expect(mock.countTo(revealPath(PROD_ID))).toBe(0);
    expect(mock.countTo(revealPath(SANDBOX_ID))).toBe(0);
  });

  test('「表示」で該当 Client の secret だけを取得し、「隠す」で再びマスクする', async ({ page }) => {
    stubDefaultList();
    mock.on(revealPath(PROD_ID), {
      status: 200,
      body: { id: PROD_ID, client_id: 'prod-client-id', client_secret: 'prod-secret-value' },
    });

    await page.goto('/mypage/');
    const prod = itemOf(page, PROD_ORG_ID);
    const row = secretRowOf(prod);

    await row.getByRole('button', { name: '表示' }).click();

    await expect(row.locator('code')).toHaveText('prod-secret-value');
    await expect(row.getByRole('button', { name: '隠す' })).toBeVisible();
    expect(mock.countTo(revealPath(PROD_ID))).toBe(1);
    // 他 Client の secret は取得されない（1 件ずつという設計の要）
    expect(mock.countTo(revealPath(SANDBOX_ID))).toBe(0);
    await expect(secretRowOf(itemOf(page, SANDBOX_ORG_ID)).locator('code')).toHaveText(SECRET_MASK);

    await row.getByRole('button', { name: '隠す' }).click();
    await expect(row.locator('code')).toHaveText(SECRET_MASK);

    // 2 回目の表示は取得済みの値を使い、再取得しない
    await row.getByRole('button', { name: '表示' }).click();
    await expect(row.locator('code')).toHaveText('prod-secret-value');
    expect(mock.countTo(revealPath(PROD_ID))).toBe(1);
  });

  test('reveal に失敗したらマスクのままエラーを表示する', async ({ page }) => {
    stubDefaultList();
    mock.on(revealPath(PROD_ID), { status: 500, body: { error: 'server_error' } });

    await page.goto('/mypage/');
    const row = secretRowOf(itemOf(page, PROD_ORG_ID));
    await row.getByRole('button', { name: '表示' }).click();

    await expect(page.locator('#list-status')).toHaveClass(/err/);
    await expect(page.locator('#list-status')).toContainText('Client Secret を取得できませんでした');
    await expect(row.locator('code')).toHaveText(SECRET_MASK);
    await expect(row.getByRole('button', { name: '表示' })).toBeEnabled();
  });

  test('「コピー」はマスクではなく取得した平文をクリップボードへ入れる', async ({ page }) => {
    stubDefaultList();
    mock.on(revealPath(PROD_ID), {
      status: 200,
      body: { id: PROD_ID, client_id: 'prod-client-id', client_secret: 'prod-secret-value' },
    });

    await page.goto('/mypage/');
    const row = secretRowOf(itemOf(page, PROD_ORG_ID));
    await row.getByRole('button', { name: 'コピー' }).click();

    await expect(row.getByRole('button', { name: 'コピー済' })).toBeVisible();
    expect(mock.countTo(revealPath(PROD_ID))).toBe(1);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('prod-secret-value');
    // コピーしても画面上はマスクのまま（肩越しの覗き見対策）
    await expect(row.locator('code')).toHaveText(SECRET_MASK);
  });

  test('Client ID はマスクせずそのままコピーできる', async ({ page }) => {
    stubDefaultList();

    await page.goto('/mypage/');
    const row = idRowOf(itemOf(page, PROD_ORG_ID));
    await row.getByRole('button', { name: 'コピー' }).click();

    await expect(row.getByRole('button', { name: 'コピー済' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('prod-client-id');
  });

  test('「再生成」は確認ダイアログの承諾後に実行し、新しい secret を全表示する', async ({ page }) => {
    stubDefaultList();
    mock.on(regeneratePath(PROD_ID), {
      status: 200,
      body: { id: PROD_ID, client_id: 'prod-client-id', client_secret: 'regenerated-secret' },
    });

    let dialogMessage = '';
    page.on('dialog', (dialog) => {
      dialogMessage = dialog.message();
      return dialog.accept();
    });

    await page.goto('/mypage/');
    const row = secretRowOf(itemOf(page, PROD_ORG_ID));
    await row.getByRole('button', { name: '再生成' }).click();

    // 生成直後は控えてもらうため全表示にする
    await expect(row.locator('code')).toHaveText('regenerated-secret');
    await expect(row.getByRole('button', { name: '隠す' })).toBeVisible();
    await expect(page.locator('#list-status')).toHaveClass(/ok/);
    await expect(page.locator('#list-status')).toContainText('再設定してください');
    expect(dialogMessage).toContain('既存の値は無効になり');
    expect(mock.countTo(regeneratePath(PROD_ID))).toBe(1);
    // 再生成後に改めて reveal する必要は無い
    expect(mock.countTo(revealPath(PROD_ID))).toBe(0);
  });

  test('確認ダイアログを取り消したら再生成しない', async ({ page }) => {
    stubDefaultList();
    mock.on(regeneratePath(PROD_ID), { status: 200, body: { client_secret: 'should-not-be-issued' } });

    page.on('dialog', (dialog) => dialog.dismiss());

    await page.goto('/mypage/');
    const row = secretRowOf(itemOf(page, PROD_ORG_ID));
    await row.getByRole('button', { name: '再生成' }).click();

    await expect(row.locator('code')).toHaveText(SECRET_MASK);
    expect(mock.countTo(regeneratePath(PROD_ID))).toBe(0);
  });

  test('secret 未設定の Client は「（未設定）」を表示し、取得を試みない', async ({ page }) => {
    stubOrganizations({
      status: 200,
      body: listBody([
        organization({
          ...PROD_ORG,
          clients: [client({ ...PROD_ORG.clients[0], has_secret: false })],
        }),
      ]),
    });

    await page.goto('/mypage/');
    const row = secretRowOf(itemOf(page, PROD_ORG_ID));

    await expect(row.locator('code')).toHaveText('（未設定）');
    await row.getByRole('button', { name: '表示' }).click();
    await row.getByRole('button', { name: 'コピー' }).click();
    await expect(row.locator('code')).toHaveText('（未設定）');
    expect(mock.countTo(revealPath(PROD_ID))).toBe(0);
  });

  test('1 サイトに Client が複数あるときだけ、どの Client かを見出しで示す', async ({ page }) => {
    // 実運用では 1 サイト 1 Client。増えた場合に区別できなくならないための分岐を固定する。
    stubOrganizations({
      status: 200,
      body: listBody([
        organization({
          ...PROD_ORG,
          clients: [
            client({ id: PROD_ID, client_id: 'prod-client-id', app_name: '管理画面' }),
            client({ id: 13, client_id: 'second-client-id', app_name: 'フロント' }),
          ],
        }),
      ]),
    });

    await page.goto('/mypage/');
    const prod = itemOf(page, PROD_ORG_ID);

    await expect(prod.locator('.ci-client')).toHaveCount(2);
    await expect(prod.locator('.ci-client-name')).toHaveText(['管理画面', 'フロント']);
  });

  test('サイトが 1 件も無ければ追加を促す案内を表示する', async ({ page }) => {
    stubOrganizations({ status: 200, body: listBody([]) });

    await page.goto('/mypage/');

    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#list-status')).toHaveClass(/info/);
    await expect(page.locator('#list-status')).toContainText('登録済みのサイトがありません');
    await expect(page.locator('.client-item')).toHaveCount(0);
    // 追加フォームは出す（ここからしか登録できないため）。
    await expect(page.locator('#add-card')).toBeVisible();
  });

  test('一覧取得に失敗したらエラーを表示する（ログイン画面には戻さない）', async ({ page }) => {
    stubOrganizations({ status: 500, body: { error: 'server_error' } });

    await page.goto('/mypage/');

    await expect(page.locator('#app-view')).toBeVisible();
    await expect(page.locator('#list-status')).toHaveClass(/err/);
    await expect(page.locator('#list-status')).toContainText('サイト情報の取得に失敗しました');
    // 上限も親候補も分からない状態では、追加しても弾かれるだけなのでフォームは出さない。
    await expect(page.locator('#add-card')).toBeHidden();
    // 一時的な障害でトークンを捨てない
    expect(await readSession(page, AT_KEY)).toBe(ACCESS_TOKEN);
  });

  test('401 ならトークンを破棄してログイン画面に戻す', async ({ page }) => {
    stubOrganizations({ status: 401, body: { error: 'invalid_token' } });

    await page.goto('/mypage/');

    await expect(page.locator('#login-view')).toBeVisible();
    await expect(page.locator('#app-view')).toBeHidden();
    expect(await readSession(page, AT_KEY)).toBeNull();
  });

  test('操作中に 401 になったらログイン画面に戻す', async ({ page }) => {
    stubDefaultList();
    mock.on(revealPath(PROD_ID), { status: 401, body: { error: 'invalid_token' } });

    await page.goto('/mypage/');
    await secretRowOf(itemOf(page, PROD_ORG_ID)).getByRole('button', { name: '表示' }).click();

    await expect(page.locator('#login-view')).toBeVisible();
    expect(await readSession(page, AT_KEY)).toBeNull();
  });

  test('ログアウトでトークンを破棄しログイン画面に戻す', async ({ page }) => {
    stubDefaultList();

    await page.goto('/mypage/');
    await expect(page.locator('#app-view')).toBeVisible();

    await page.click('#logout-link');

    await expect(page.locator('#login-view')).toBeVisible();
    await expect(page.locator('#app-view')).toBeHidden();
    expect(await readSession(page, AT_KEY)).toBeNull();
    // reload 後に一覧を取りにいかない
    expect(listCalls()).toHaveLength(1);
  });

  test('組織名が無くても組織コードだけで表示できる', async ({ page }) => {
    stubOrganizations({
      status: 200,
      body: listBody([organization({ id: 21, code: 'code-only-example-com', name: '' })]),
    });

    await page.goto('/mypage/');

    await expect(itemOf(page, 21).locator('.ci-code')).toHaveText('code-only-example-com');
    await expect(itemOf(page, 21).locator('.ci-owner')).toHaveCount(0);
  });

  test('サイト名や組織コードに HTML が含まれてもテキストとして描画する（XSS 回避）', async ({ page }) => {
    stubOrganizations({
      status: 200,
      body: listBody([
        organization({
          id: 31,
          code: '<script>window.__xss2=1</script>',
          name: '<img src=x onerror="window.__xss=1">',
          clients: [client({ id: 32, client_id: 'xss-client', has_secret: false })],
        }),
      ]),
    });

    await page.goto('/mypage/');

    const item = itemOf(page, 31);
    await expect(item.locator('.ci-code')).toContainText('<script>');
    await expect(item.locator('.ci-owner')).toContainText('<img src=x onerror=');
    expect(await item.locator('img').count()).toBe(0);
    expect(await item.locator('script').count()).toBe(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(await page.evaluate(() => (window as unknown as { __xss2?: number }).__xss2)).toBeUndefined();
  });

  /**
   * サイト（Organization）の追加。
   *
   * 制約は 2 つあり、どちらも一覧を数えないと分からない:
   *   - 本番サイトは account.max_sites 件まで（テストサイトは数えない）
   *   - テストサイトは本番サイト 1 件につき 1 件まで
   * 送信して 422 を受けてから気づくのではなく、選ぶ前に理由を出すことを固定する。
   */
  test.describe('サイト追加', () => {
    test('本番サイトを追加し、一覧を取り直す', async ({ page }) => {
      const added = organization({
        id: ADDED_ORG_ID,
        code: 'added-example-jp',
        clients: [client({ id: 14, client_id: 'added-client-id' })],
      });
      let current = listBody([PROD_ORG, SANDBOX_ORG]);

      stubOrganizations(
        () => ({ status: 200, body: current }),
        () => {
          current = listBody([PROD_ORG, SANDBOX_ORG, added]);
          return {
            status: 201,
            body: {
              id: ADDED_ORG_ID,
              code: 'added-example-jp',
              name: 'サンプル株式会社',
              is_sandbox: false,
              parent_organization_id: null,
              client: { id: 14, client_id: 'added-client-id', has_secret: true },
            },
          };
        }
      );

      await page.goto('/mypage/');
      await expect(page.locator('#site-usage')).toHaveText('1 / 10 件');

      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/ok/);
      await expect(page.locator('#add-status')).toContainText('サイトを追加しました');
      expect(createCalls()).toHaveLength(1);
      expect(createCalls()[0].json).toEqual({
        site_url: 'https://added.example.jp/',
        ec_cube_version: '4',
      });

      // 追加後は一覧を取り直し、残枠の表示も更新する。
      expect(listCalls()).toHaveLength(2);
      await expect(page.locator('.client-item')).toHaveCount(3);
      await expect(itemOf(page, ADDED_ORG_ID)).toBeVisible();
      await expect(page.locator('#site-usage')).toHaveText('2 / 10 件');
      // 入力欄は次の追加に備えて空にする。
      await expect(page.locator('#add-url')).toHaveValue('');
    });

    test('EC-CUBE のバージョンを選んで送る', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 201,
        body: { id: ADDED_ORG_ID, code: 'added-example-jp', is_sandbox: false },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.check('input[name="add_version"][value="2"]');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/ok/);
      expect(createCalls()[0].json).toMatchObject({ ec_cube_version: '2' });
    });

    test('テストサイトは紐づける本番サイトを選んで追加する', async ({ page }) => {
      const secondProd = organization({ id: 201, code: 'second-example-com' });
      stubOrganizations({ status: 200, body: listBody([PROD_ORG, SANDBOX_ORG, secondProd]) }, () => ({
        status: 201,
        body: { id: 202, code: 'stg-second-example-com', is_sandbox: true, parent_organization_id: 201 },
      }));

      await page.goto('/mypage/');

      // 本番サイトの選択欄はテストを選ぶまで出さない。
      await expect(page.locator('#f-add-parent')).toBeHidden();
      await page.check('#add-kind-sandbox');
      await expect(page.locator('#f-add-parent')).toBeVisible();

      // 既にテストサイトを持つ本番サイトは候補に出さない（送っても 422 になるため）。
      expect(
        await page.locator('#add-parent option').evaluateAll((els) =>
          els.map((e) => (e as HTMLOptionElement).value)
        )
      ).toEqual(['201']);
      await expect(page.locator('#add-parent option')).toContainText(['second-example-com']);

      await page.fill('#add-url', 'https://stg.second.example.com/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/ok/);
      expect(createCalls()[0].json).toEqual({
        site_url: 'https://stg.second.example.com/',
        ec_cube_version: '4',
        is_sandbox: true,
        parent_organization_id: 201,
      });
    });

    test('種別を本番に戻すと親サイトの指定は送らない', async ({ page }) => {
      const secondProd = organization({ id: 201, code: 'second-example-com' });
      stubOrganizations({ status: 200, body: listBody([PROD_ORG, secondProd]) }, () => ({
        status: 201,
        body: { id: ADDED_ORG_ID, code: 'added-example-jp', is_sandbox: false },
      }));

      await page.goto('/mypage/');
      await page.check('#add-kind-sandbox');
      await expect(page.locator('#f-add-parent')).toBeVisible();
      await page.check('#add-kind-production');
      await expect(page.locator('#f-add-parent')).toBeHidden();

      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/ok/);
      expect(createCalls()[0].json).toEqual({
        site_url: 'https://added.example.jp/',
        ec_cube_version: '4',
      });
    });

    test('https でない URL は送信せずその場で指摘する', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      await page.fill('#add-url', 'http://insecure.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#f-add-url')).toHaveClass(/invalid/);
      expect(createCalls()).toHaveLength(0);

      // 直せば警告は消える。
      await page.fill('#add-url', 'https://secure.example.jp/');
      await expect(page.locator('#f-add-url')).not.toHaveClass(/invalid/);
    });

    test('URL が空でも送信しない', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      await page.click('#add-btn');

      await expect(page.locator('#f-add-url')).toHaveClass(/invalid/);
      expect(createCalls()).toHaveLength(0);
    });

    test('本番サイトが上限に達していたら本番を選べず、理由を出す', async ({ page }) => {
      stubOrganizations({ status: 200, body: listBody([PROD_ORG], 1) });

      await page.goto('/mypage/');

      await expect(page.locator('#site-usage')).toHaveText('1 / 1 件');
      await expect(page.locator('#add-kind-production')).toBeDisabled();
      await expect(page.locator('#add-kind-hint')).toContainText('上限の 1 件に達しています');
      // まだテストサイトは追加できるので、選択はそちらへ寄せる。
      await expect(page.locator('#add-kind-sandbox')).toBeChecked();
      await expect(page.locator('#f-add-parent')).toBeVisible();
      await expect(page.locator('#add-btn')).toBeEnabled();
    });

    test('すべての本番サイトにテストサイトがあればテストを選べない', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');

      await expect(page.locator('#add-kind-sandbox')).toBeDisabled();
      await expect(page.locator('#add-kind-production')).toBeChecked();
      await expect(page.locator('#add-kind-hint')).toContainText('すべての本番サイトにテストサイトが登録済み');
      await expect(page.locator('#add-btn')).toBeEnabled();
    });

    test('サイトが 1 件も無ければテストサイトは選べない', async ({ page }) => {
      stubOrganizations({ status: 200, body: listBody([]) });

      await page.goto('/mypage/');

      await expect(page.locator('#add-kind-sandbox')).toBeDisabled();
      await expect(page.locator('#add-kind-hint')).toContainText('先に本番サイトを追加してください');
      await expect(page.locator('#add-btn')).toBeEnabled();
    });

    test('どちらの種別も選べないときは入力させない', async ({ page }) => {
      // 本番は上限、テストは追加先が無い状態。送れば必ず弾かれるので入力欄ごと止める。
      stubOrganizations({ status: 200, body: listBody([PROD_ORG, SANDBOX_ORG], 1) });

      await page.goto('/mypage/');

      await expect(page.locator('#add-kind-production')).toBeDisabled();
      await expect(page.locator('#add-kind-sandbox')).toBeDisabled();
      await expect(page.locator('#add-url')).toBeDisabled();
      await expect(page.locator('#add-btn')).toBeDisabled();
      await expect(page.locator('#add-kind-hint')).toContainText('上限の 1 件に達しています');
      await expect(page.locator('#add-kind-hint')).toContainText('すべての本番サイトにテストサイトが登録済み');
    });

    test('登録済みドメインのエラーはマイページ向けの文言に差し替える', async ({ page }) => {
      // サーバの文言は申込フォームと共用で「別のサイト URL でお申し込みください」。
      // マイページでは、自分の既存サイトと導出後の組織コードが衝突した場合もここに来るため、
      // 「www. の有無だけが違う URL も同じサイトとして扱われる」ことまで伝える。
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 422,
        body: {
          error: 'organization_already_exists',
          error_description: 'このドメインは既に EcAuth に登録されています。別のサイト URL でお申し込みください。',
          field: 'site_url',
        },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://www.shop.example.com/');
      await page.click('#add-btn');

      const status = page.locator('#add-status');
      await expect(status).toHaveClass(/err/);
      await expect(status).toContainText('「www.」の有無だけが違う URL も同じサイトとして扱われます');
      await expect(status).not.toContainText('お申し込みください');
      // サーバが指摘したフィールドを画面上でも赤くする。
      await expect(page.locator('#f-add-url')).toHaveClass(/invalid/);
      // 入力は残し、直して再送できるようにする。
      await expect(page.locator('#add-url')).toHaveValue('https://www.shop.example.com/');
      await expect(page.locator('#add-btn')).toBeEnabled();
      // 失敗したので一覧は取り直さない。
      expect(listCalls()).toHaveLength(1);
    });

    test('削除済みドメインのエラーはサーバの文言をそのまま出す', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 422,
        body: {
          error: 'organization_deleted',
          error_description:
            'このドメインは削除済みのサイトで使用されています。同じドメインでの再登録はできません。',
          field: 'site_url',
        },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://deleted.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/err/);
      await expect(page.locator('#add-status')).toHaveText(
        'このドメインは削除済みのサイトで使用されています。同じドメインでの再登録はできません。'
      );
    });

    test('並行追加の競合（409）は差し替えず、やり直しを促す文言のまま出す', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 409,
        body: {
          error: 'organization_already_exists',
          error_description: 'サイトの登録が競合しました。時間をおいて再度お試しください。',
          field: 'site_url',
        },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveText(
        'サイトの登録が競合しました。時間をおいて再度お試しください。'
      );
    });

    test('サーバが理由を返さない失敗は汎用メッセージにする', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 500,
        body: { error: 'server_error' },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#add-status')).toHaveClass(/err/);
      await expect(page.locator('#add-status')).toContainText('サイトを追加できませんでした');
      await expect(page.locator('#add-btn')).toBeEnabled();
    });

    test('追加後の一覧再取得に失敗したら、見えない場所に完了メッセージを残さない', async ({ page }) => {
      // 再取得に失敗すると追加フォームごと隠れる（上限も親候補も分からないため）。
      // そこに成功状態を書くと、次に一覧が復帰したとき古いメッセージが出てしまう。
      let listFails = false;
      stubOrganizations(
        () => (listFails ? { status: 500, body: { error: 'server_error' } } : { status: 200, body: DEFAULT_BODY }),
        () => {
          listFails = true;
          return { status: 201, body: { id: ADDED_ORG_ID, code: 'added-example-jp', is_sandbox: false } };
        }
      );

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#list-status')).toHaveClass(/err/);
      await expect(page.locator('#add-card')).toBeHidden();
      await expect(page.locator('#add-status')).not.toHaveClass(/ok/);
    });

    test('エラー文言に HTML が含まれてもテキストとして描画する（XSS 回避）', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 422,
        body: {
          error: 'invalid_site_url',
          error_description: '<img src=x onerror="window.__xss4=1">',
          field: 'site_url',
        },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      const status = page.locator('#add-status');
      await expect(status).toContainText('<img src=x onerror=');
      expect(await status.locator('img').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __xss4?: number }).__xss4)).toBeUndefined();
    });

    test('追加中に 401 になったらログイン画面に戻す', async ({ page }) => {
      stubOrganizations({ status: 200, body: DEFAULT_BODY }, () => ({
        status: 401,
        body: { error: 'invalid_token' },
      }));

      await page.goto('/mypage/');
      await page.fill('#add-url', 'https://added.example.jp/');
      await page.click('#add-btn');

      await expect(page.locator('#login-view')).toBeVisible();
      expect(await readSession(page, AT_KEY)).toBeNull();
    });
  });

  /**
   * サイト（Organization）の削除。
   *
   * サイト URL の変更は提供しないため、付け替えは「追加 → 動作確認 → 旧サイト削除」で行う。
   * つまり削除は必須の導線だが、client_id もパスキーも失われ、同じドメインで登録し直すことも
   * できない。window.confirm では収まらないので、消えるサイトを列挙した確認ブロックを挟む。
   */
  /*
   * 既存サイトへの Client 追加（EcAuthDocs#121 項目 3）。
   * POST /v1/account/organizations/{id}/clients。サイト（Organization）を増やさず、
   * 同じ接続先に Client だけを足す。本番サイトへの追加はサイト追加の本番と同じ枠を使う。
   */
  test.describe('Client 追加', () => {
    /** カード内の Client 追加フォーム。 */
    function clientAddOf(item: Locator): Locator {
      return item.locator('.client-add');
    }
    function clientAddButtonOf(item: Locator): Locator {
      return item.getByRole('button', { name: /Client を追加/ });
    }

    test('フォームを開くまで追加 API を呼ばず、開いたら URL 欄にフォーカスする', async ({ page }) => {
      stubDefaultList();
      mock.on(clientsPath(PROD_ORG_ID), { status: 599, body: { error: 'unexpected_post' } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);

      await expect(clientAddOf(prod)).toBeHidden();
      await clientAddButtonOf(prod).click();

      await expect(clientAddOf(prod)).toBeVisible();
      await expect(clientAddOf(prod).locator('.ca-title')).toContainText('「shop-example-com」に Client を追加します');
      await expect(clientAddOf(prod).locator('.ca-url')).toBeFocused();
      expect(mock.countTo(clientsPath(PROD_ORG_ID))).toBe(0);
    });

    test('本番サイトに Client を追加し、一覧を取り直して枠の表示も更新する', async ({ page }) => {
      const addedClient = client({
        id: 15,
        client_id: 'prod-wp-client-id',
        app_name: 'WordPress',
        redirect_uris: ['https://blog.example.com/ecauth/callback'],
        allowed_rp_ids: ['blog.example.com'],
      });
      let current = listBody([PROD_ORG, SANDBOX_ORG]);
      stubOrganizations(() => ({ status: 200, body: current }));
      mock.on(clientsPath(PROD_ORG_ID), () => {
        current = listBody([
          organization({ ...PROD_ORG, clients: [...PROD_ORG.clients, addedClient] }),
          SANDBOX_ORG,
        ]);
        return {
          status: 201,
          body: {
            organization_id: PROD_ORG_ID,
            id: 15,
            client_id: 'prod-wp-client-id',
            has_secret: true,
            app_name: 'WordPress',
            redirect_uris: ['https://blog.example.com/ecauth/callback'],
            allowed_rp_ids: ['blog.example.com'],
          },
        };
      });

      await page.goto('/mypage/');
      await expect(page.locator('#site-usage')).toHaveText('1 / 10 件');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();

      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('https://blog.example.com/');
      await form.locator('input[type="radio"][value="other"]').check();
      await form.locator('.ca-name').fill('WordPress');
      await form.getByRole('button', { name: '追加する' }).click();

      // 追加先 Organization の Id をパスに、URL・プラットフォーム・表示名をボディに送る。
      const calls = mock.callsTo(clientsPath(PROD_ORG_ID));
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('POST');
      expect(authorizationOf(calls[0])).toBe(`Bearer ${ACCESS_TOKEN}`);
      expect(calls[0].json).toEqual({
        site_url: 'https://blog.example.com/',
        ec_cube_version: 'other',
        app_name: 'WordPress',
      });

      // 一覧を取り直し、同じカードに 2 つ目の Client が見出し付きで並ぶ。サイト数は増えない。
      await expect(page.locator('#list-status')).toHaveClass(/ok/);
      await expect(page.locator('#list-status')).toContainText('「shop-example-com」に Client を追加しました');
      expect(listCalls()).toHaveLength(2);
      await expect(page.locator('.client-item')).toHaveCount(2);
      await expect(itemOf(page, PROD_ORG_ID).locator('.ci-client')).toHaveCount(2);
      await expect(itemOf(page, PROD_ORG_ID).locator('.ci-client-name')).toHaveText(['本番サイト', 'WordPress']);
      await expect(idRowOf(itemOf(page, PROD_ORG_ID).locator('.ci-client').nth(1))).toContainText('prod-wp-client-id');
      // 本番サイト配下の Client 数が枠を使う（サーバの production_site_count と同じ単位）。
      await expect(page.locator('#site-usage')).toHaveText('2 / 10 件');
    });

    test('表示名が空なら app_name を送らず、プラットフォームの既定は 4 系', async ({ page }) => {
      stubDefaultList();
      mock.on(clientsPath(SANDBOX_ORG_ID), { status: 201, body: { organization_id: SANDBOX_ORG_ID, id: 16, client_id: 'x' } });

      await page.goto('/mypage/');
      const sandbox = itemOf(page, SANDBOX_ORG_ID);
      await clientAddButtonOf(sandbox).click();
      await clientAddOf(sandbox).locator('.ca-url').fill('https://stg-blog.example.com/');
      await clientAddOf(sandbox).getByRole('button', { name: '追加する' }).click();

      await expect(page.locator('#list-status')).toHaveClass(/ok/);
      expect(mock.callsTo(clientsPath(SANDBOX_ORG_ID))[0].json).toEqual({
        site_url: 'https://stg-blog.example.com/',
        ec_cube_version: '4',
      });
    });

    test('https でない URL は送らずに欄を赤くする', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('http://blog.example.com/');
      await form.getByRole('button', { name: '追加する' }).click();

      await expect(form.locator('.field').first()).toHaveClass(/invalid/);
      expect(mock.countTo(clientsPath(PROD_ORG_ID))).toBe(0);

      // 直すと赤は消える。
      await form.locator('.ca-url').fill('https://blog.example.com/');
      await expect(form.locator('.field').first()).not.toHaveClass(/invalid/);
    });

    test('サーバが理由を返さない失敗は Client 追加向けの汎用メッセージにする', async ({ page }) => {
      // サイト追加（新しい Organization）の既定文言「サイトを追加できませんでした」を流用すると、
      // Client 追加の失敗がサイト作成の失敗に見える。処理種別に合った文言を出す。
      stubDefaultList();
      mock.on(clientsPath(PROD_ORG_ID), { status: 500, body: { error: 'server_error' } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('https://blog.example.com/');
      await form.locator('input[type="radio"][value="other"]').check();
      await form.getByRole('button', { name: '追加する' }).click();

      const status = form.locator('[data-status="client-add"]');
      await expect(status).toHaveClass(/err/);
      await expect(status).toContainText('Client を追加できませんでした');
      await expect(status).not.toContainText('サイトを追加できませんでした');
      await expect(form.getByRole('button', { name: '追加する' })).toBeEnabled();
    });

    test('追加後の一覧再取得に失敗したらフォームを閉じ、ボタンを再び押せる状態に戻す', async ({ page }) => {
      // loadSites は失敗時に既存カードを残すため、後始末をしないと「追加中…」のまま
      // 閉じられないフォームが残る。Client は作成済みなので入力は初期化して閉じる。
      let listFails = false;
      stubOrganizations(() =>
        listFails ? { status: 500, body: { error: 'server_error' } } : { status: 200, body: DEFAULT_BODY }
      );
      mock.on(clientsPath(PROD_ORG_ID), () => {
        listFails = true;
        return {
          status: 201,
          body: client({
            id: 15,
            client_id: 'prod-wp-client-id',
            app_name: 'WordPress',
            redirect_uris: ['https://blog.example.com/ecauth/callback'],
            allowed_rp_ids: ['blog.example.com'],
          }),
        };
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('https://blog.example.com/');
      await form.locator('.ca-name').fill('WordPress');
      await form.getByRole('button', { name: '追加する' }).click();

      // 一覧側にエラー、フォームは閉じる。完了メッセージは出さない。
      await expect(page.locator('#list-status')).toHaveClass(/err/);
      await expect(form).toBeHidden();
      await expect(page.locator('#list-status')).not.toContainText('Client を追加しました');

      // trigger は再び押せ、開き直したフォームは初期状態（入力空・ボタン有効・ラベル復元）。
      await expect(clientAddButtonOf(prod)).toBeEnabled();
      await clientAddButtonOf(prod).click();
      await expect(form).toBeVisible();
      await expect(form.locator('.ca-url')).toHaveValue('');
      await expect(form.locator('.ca-name')).toHaveValue('');
      await expect(form.getByRole('button', { name: '追加する' })).toBeEnabled();
      await expect(form.getByRole('button', { name: 'やめる' })).toBeEnabled();
    });

    test('本番サイトが上限に達していると本番の Client 追加は押せず、テストサイトには追加できる', async ({ page }) => {
      // max_sites = 1 で本番 Client が 1 件。本番への追加はサーバも 422 で弾くため、押す前に止める。
      stubOrganizations({ status: 200, body: listBody([PROD_ORG, SANDBOX_ORG], 1) });

      await page.goto('/mypage/');
      await expect(page.locator('#site-usage')).toHaveText('1 / 1 件');

      const prodButton = clientAddButtonOf(itemOf(page, PROD_ORG_ID));
      await expect(prodButton).toBeDisabled();
      await expect(prodButton).toHaveAttribute('title', /上限の 1 件に達しています/);

      // テストサイト配下の Client は枠に数えないので追加できる。
      await expect(clientAddButtonOf(itemOf(page, SANDBOX_ORG_ID))).toBeEnabled();
    });

    test('他の組織が使うドメインなら 422 の理由を表示し、URL 欄を赤くする', async ({ page }) => {
      stubDefaultList();
      mock.on(clientsPath(PROD_ORG_ID), {
        status: 422,
        body: {
          error: 'organization_already_exists',
          error_description: 'このドメインは既に EcAuth に登録されています。別のサイト URL でお申し込みください。',
          field: 'site_url',
        },
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('https://taken.example.com/');
      await form.getByRole('button', { name: '追加する' }).click();

      const status = form.locator('[data-status="client-add"]');
      await expect(status).toHaveClass(/err/);
      // 申込向けの文言はマイページの文脈に合わないので差し替える（サイト追加と同じ）。
      await expect(status).toContainText('既に別のサイトとして登録されています');
      await expect(form.locator('.field').first()).toHaveClass(/invalid/);
      // 一覧は取り直さない（失敗時に入力を残すため）。
      expect(listCalls()).toHaveLength(1);
      await expect(form.locator('.ca-url')).toHaveValue('https://taken.example.com/');
      await expect(form.getByRole('button', { name: '追加する' })).toBeEnabled();
    });

    test('上限超過などサーバの 422 はその文言をそのまま出す', async ({ page }) => {
      stubDefaultList();
      mock.on(clientsPath(PROD_ORG_ID), {
        status: 422,
        body: {
          error: 'site_limit_exceeded',
          error_description: '登録できる本番サイトは 10 件までです。不要なサイトを削除するか、サポートにお問い合わせください。',
          field: 'site_url',
        },
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      await clientAddOf(prod).locator('.ca-url').fill('https://blog.example.com/');
      await clientAddOf(prod).getByRole('button', { name: '追加する' }).click();

      await expect(clientAddOf(prod).locator('[data-status="client-add"]')).toContainText('登録できる本番サイトは 10 件までです');
    });

    test('「やめる」でフォームを閉じ、入力エラーの表示も消す', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      const form = clientAddOf(prod);
      await form.locator('.ca-url').fill('not a url');
      await form.getByRole('button', { name: '追加する' }).click();
      await expect(form.locator('.field').first()).toHaveClass(/invalid/);

      await form.getByRole('button', { name: 'やめる' }).click();
      await expect(form).toBeHidden();
      await expect(clientAddButtonOf(prod)).toHaveAttribute('aria-expanded', 'false');

      await clientAddButtonOf(prod).click();
      await expect(form.locator('.field').first()).not.toHaveClass(/invalid/);
    });

    test('別のカードのフォームや削除確認を開くと前のフォームは閉じる', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      const sandbox = itemOf(page, SANDBOX_ORG_ID);

      await clientAddButtonOf(prod).click();
      await expect(clientAddOf(prod)).toBeVisible();

      await clientAddButtonOf(sandbox).click();
      await expect(clientAddOf(sandbox)).toBeVisible();
      await expect(clientAddOf(prod)).toBeHidden();

      // 削除確認を開いても閉じる（どのサイトへの操作か読み取りにくくなるため）。
      await prod.getByRole('button', { name: /削除/ }).click();
      await expect(confirmOf(prod)).toBeVisible();
      await expect(clientAddOf(sandbox)).toBeHidden();
    });

    test('追加中に 401 になったらログイン画面に戻す', async ({ page }) => {
      stubDefaultList();
      mock.on(clientsPath(PROD_ORG_ID), { status: 401, body: { error: 'invalid_token' } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await clientAddButtonOf(prod).click();
      await clientAddOf(prod).locator('.ca-url').fill('https://blog.example.com/');
      await clientAddOf(prod).getByRole('button', { name: '追加する' }).click();

      await expect(page.locator('#login-view')).toBeVisible();
      expect(await readSession(page, AT_KEY)).toBeNull();
    });
  });

  /*
   * 管理者ログイン用とお客様ログイン用の区別（EcAuth#603）。
   * 取り違えるとログインできないため、呼び名・並び・コピー後の案内・枠の数え方を固定する。
   */
  test.describe('Client の用途', () => {
    const CUSTOMER_ID = 21;
    const adminClient = (overrides: Partial<MockClient> = {}) =>
      client({
        id: PROD_ID,
        client_id: 'ec-shop-admin',
        app_name: 'サンプル株式会社',
        subject_type: 'b2b',
        customer_client_id: CUSTOMER_ID,
        can_add_customer_client: false,
        ...overrides,
      });
    const customerClient = (overrides: Partial<MockClient> = {}) =>
      client({
        id: CUSTOMER_ID,
        client_id: 'ec-shop-front-customer',
        app_name: 'サンプル株式会社',
        subject_type: 'b2c',
        customer_client_id: null,
        can_add_customer_client: false,
        ...overrides,
      });
    const site = (clients: MockClient[]) => organization({ id: PROD_ORG_ID, code: 'shop-example-com', clients });
    const list = (clients: MockClient[], max = 10): MockResponse => ({
      body: { organizations: [site(clients)], max_sites: max, production_site_count: 1 },
    });

    test('用途を見出しと項目名に出し、API の順序によらず管理者用を先に並べる', async ({ page }) => {
      mock.on(ORGANIZATIONS_PATH, list([customerClient(), adminClient()]));
      await page.goto('/mypage/');

      const blocks = page.locator('.ci-client');
      await expect(blocks).toHaveCount(2);
      await expect(blocks.nth(0)).toHaveAttribute('data-purpose', 'admin');
      await expect(blocks.nth(0).getByRole('heading', { name: '管理者ログイン用' })).toBeVisible();
      await expect(blocks.nth(0).locator('.secret-row .label')).toHaveText(['管理者用 Client ID', '管理者用 Client Secret']);
      await expect(blocks.nth(0).locator('code').first()).toHaveText('ec-shop-admin');
      await expect(blocks.nth(1).getByRole('heading', { name: 'お客様ログイン用' })).toBeVisible();
      await expect(blocks.nth(1).locator('.secret-row .label')).toHaveText(['お客様用 Client ID', 'お客様用 Client Secret']);
      await expect(blocks.nth(1).locator('code').first()).toHaveText('ec-shop-front-customer');
      await expect(blocks.nth(1)).toContainText('設定は不要です');
      await expect(page.locator('.next-step')).toContainText('管理者用の Client ID', { useInnerText: true });
      // アプリケーションは 1 つなので、同じ名前を 2 回出さない。空き枠も出さない。
      await expect(page.locator('.ci-client-name')).toHaveCount(0);
      await expect(page.locator('.ci-slot')).toHaveCount(0);
      // 編集欄のヒントも用途に合わせる。
      await expect(blocks.nth(1).locator('.ci-settings[data-section="allowed_rp_ids"]')).toContainText('ショップのホスト名だけ');
    });

    test('コピーした直後に、何をコピーしたかと貼り付け先を出し、前の案内は消す', async ({ page }) => {
      mock.on(ORGANIZATIONS_PATH, list([adminClient(), customerClient()]));
      await page.goto('/mypage/');

      const admin = page.locator('.ci-client[data-purpose="admin"]');
      const customer = page.locator('.ci-client[data-purpose="customer"]');
      await admin.getByRole('button', { name: 'コピー' }).first().click();
      await expect(admin.locator('.pp-copied')).toHaveText(
        '管理者用 Client ID をコピーしました。管理画面の「EcAuth 設定」に貼り付けてください。');

      await customer.getByRole('button', { name: 'コピー' }).first().click();
      await expect(customer.locator('.pp-copied')).toContainText('お客様用 Client ID をコピーしました。管理者用の欄には貼り付けないでください。');
      await expect(admin.locator('.pp-copied')).toHaveText('');
    });

    test('再生成の確認で、どちらの Client Secret かを示す', async ({ page }) => {
      mock.on(ORGANIZATIONS_PATH, list([adminClient(), customerClient()]));
      await page.goto('/mypage/');

      let message = '';
      page.once('dialog', (d) => { message = d.message(); void d.dismiss(); });
      await page.locator('.ci-client[data-purpose="customer"]').getByRole('button', { name: '再生成' }).click();
      expect(message).toContain('お客様用 Client Secret を再生成します');
      // 設定先のプラグインがまだ無いので、再設定は求めない。
      expect(message).not.toContain('再設定');
    });

    test('お客様ログイン用が無いサイトには空き枠を出し、1 クリックで追加する', async ({ page }) => {
      let added = false;
      mock.on(ORGANIZATIONS_PATH, () =>
          added ? list([adminClient(), customerClient()], 1)
            : list([adminClient({ customer_client_id: null, can_add_customer_client: true })], 1));
      mock.on(customerClientPath(PROD_ID), () => { added = true; return { status: 201, body: { id: CUSTOMER_ID } }; });
      await page.goto('/mypage/');
      // 本番の枠が埋まっていても追加できる（件数に数えない）。
      await expect(page.locator('#site-usage')).toHaveText('1 / 1 件');

      await page.locator('.ci-slot').getByRole('button', { name: 'お客様ログイン用を追加' }).click();

      await expect(page.locator('#list-status')).toContainText('お客様ログイン用の Client を追加しました');
      await expect(page.locator('.ci-slot')).toHaveCount(0);
      await expect(page.locator('.ci-client[data-purpose="customer"]')).toHaveCount(1);
      await expect(page.locator('#site-usage')).toHaveText('1 / 1 件');
      expect(mock.calls.filter((r) => r.path === customerClientPath(PROD_ID) && r.method === 'POST')).toHaveLength(1);
    });

    test('別のタブで追加済み（409）なら、一覧を取り直して見せる', async ({ page }) => {
      let added = false;
      mock.on(ORGANIZATIONS_PATH, () =>
          added ? list([adminClient(), customerClient()])
            : list([adminClient({ customer_client_id: null, can_add_customer_client: true })]));
      mock.on(customerClientPath(PROD_ID), () => {
          added = true;
          return { status: 409, body: { error: 'customer_client_already_exists', error_description: 'お客様ログイン用の Client は既に登録されています。' } };
        });
      await page.goto('/mypage/');
      await page.locator('.ci-slot').getByRole('button', { name: 'お客様ログイン用を追加' }).click();

      await expect(page.locator('#list-status')).toContainText('既に登録されています');
      await expect(page.locator('.ci-client[data-purpose="customer"]')).toHaveCount(1);
    });

    test('追加に失敗したら枠の中に理由を出し、押し直せる', async ({ page }) => {
      mock.on(ORGANIZATIONS_PATH, list([adminClient({ customer_client_id: null, can_add_customer_client: true })]));
      mock.on(customerClientPath(PROD_ID), { status: 500, body: {} });
      await page.goto('/mypage/');
      const slot = page.locator('.ci-slot');
      await slot.getByRole('button', { name: 'お客様ログイン用を追加' }).click();

      await expect(slot.locator('.status')).toContainText('追加できませんでした');
      await expect(slot.getByRole('button', { name: 'お客様ログイン用を追加' })).toBeEnabled();
    });

    test('アプリケーションが複数なら、対になる 2 件を続けて並べて名前を出す', async ({ page }) => {
      const wp = { app_name: 'WordPress' };
      mock.on(ORGANIZATIONS_PATH, list([
          adminClient({ app_name: 'EC-CUBE' }),
          adminClient({ id: 31, client_id: 'ec-shop-wp', customer_client_id: 32, ...wp }),
          customerClient({ id: 32, client_id: 'ec-shop-front-wp', ...wp }),
          customerClient({ app_name: 'EC-CUBE' }),
        ]));
      await page.goto('/mypage/');

      await expect(page.locator('.ci-client .secret-row').filter({ hasText: 'Client ID' }).locator('code')).toHaveText([
        'ec-shop-admin', 'ec-shop-front-customer', 'ec-shop-wp', 'ec-shop-front-wp',
      ]);
      await expect(page.locator('.ci-client-name')).toHaveText(['EC-CUBE', 'EC-CUBE', 'WordPress', 'WordPress']);
      await expect(page.locator('#site-usage')).toHaveText('2 / 10 件');
    });

    test('用途を返さない旧 API では従来の表示にする', async ({ page }) => {
      mock.on(ORGANIZATIONS_PATH, list([client({ id: PROD_ID, client_id: 'legacy' })]));
      await page.goto('/mypage/');

      await expect(page.locator('.ci-client .label').first()).toHaveText('Client ID');
      await expect(page.locator('.pp-head')).toHaveCount(0);
      // 画面に無い区別を説明しない。
      await expect(page.locator('#app-view')).not.toContainText('お客様ログイン用', { useInnerText: true });
      await expect(page.locator('.ci-slot')).toHaveCount(0);
    });
  });

  test.describe('サイト削除', () => {
    test('確認ブロックを開くまで削除 API を呼ばない', async ({ page }) => {
      stubDefaultList();
      mock.on(deletePath(PROD_ORG_ID), { status: 200, body: { deleted_organization_ids: [PROD_ORG_ID] } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);

      await expect(confirmOf(prod)).toBeHidden();
      await prod.getByRole('button', { name: /削除/ }).click();

      await expect(confirmOf(prod)).toBeVisible();
      expect(mock.countTo(deletePath(PROD_ORG_ID))).toBe(0);
    });

    test('本番サイトの確認には一緒に消えるテストサイトを列挙する', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();

      const confirm = confirmOf(prod);
      // どのサイトを消すのかは組織コードで示す（組織名は全サイトで同じ値になるため）。
      await expect(confirm.locator('.sc-title')).toContainText('「shop-example-com」を削除します');
      await expect(confirm.locator('.sc-list li')).toHaveText([
        'shop-example-com（本番サイト）',
        'stg-shop-example-com（テストサイト）',
      ]);
      await expect(confirm).toContainText('登録済みのパスキーもすべて無効になります');
      await expect(confirm).toContainText('同じドメインで登録し直すことはできません');

      // テストサイト側の確認には、そのサイトだけが並ぶ。
      const sandbox = itemOf(page, SANDBOX_ORG_ID);
      await sandbox.getByRole('button', { name: /削除/ }).click();
      await expect(confirmOf(sandbox).locator('.sc-list li')).toHaveText([
        'stg-shop-example-com（テストサイト）',
      ]);
    });

    test('別のカードの確認を開くと前の確認は閉じる', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      await itemOf(page, PROD_ORG_ID).getByRole('button', { name: /削除/ }).click();
      await expect(confirmOf(itemOf(page, PROD_ORG_ID))).toBeVisible();

      await itemOf(page, SANDBOX_ORG_ID).getByRole('button', { name: /削除/ }).click();

      // 2 つ開いていると、どちらを消すのか読み取りにくい。
      await expect(confirmOf(itemOf(page, SANDBOX_ORG_ID))).toBeVisible();
      await expect(confirmOf(itemOf(page, PROD_ORG_ID))).toBeHidden();
    });

    test('「やめる」で確認を閉じ、API は呼ばない', async ({ page }) => {
      stubDefaultList();
      mock.on(deletePath(PROD_ORG_ID), { status: 200, body: { deleted_organization_ids: [PROD_ORG_ID] } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();
      await confirmOf(prod).getByRole('button', { name: 'やめる' }).click();

      await expect(confirmOf(prod)).toBeHidden();
      expect(mock.countTo(deletePath(PROD_ORG_ID))).toBe(0);
      await expect(page.locator('.client-item')).toHaveCount(2);
    });

    test('「削除する」で削除し、一覧を取り直して完了を伝える', async ({ page }) => {
      let current = listBody([PROD_ORG, SANDBOX_ORG]);
      stubOrganizations(() => ({ status: 200, body: current }));
      mock.on(deletePath(PROD_ORG_ID), () => {
        // 本番を消すと、紐づくテストサイトもサーバ側でカスケード削除される。
        current = listBody([]);
        return {
          status: 200,
          body: {
            deleted_organization_ids: [PROD_ORG_ID, SANDBOX_ORG_ID],
            deleted_at: '2026-08-06T00:00:00+00:00',
          },
        };
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();
      await confirmOf(prod).getByRole('button', { name: '削除する' }).click();

      await expect(page.locator('#list-status')).toHaveClass(/ok/);
      await expect(page.locator('#list-status')).toContainText('テストサイトを含む 2 件');
      expect(mock.countTo(deletePath(PROD_ORG_ID))).toBe(1);
      expect(listCalls()).toHaveLength(2);
      await expect(page.locator('.client-item')).toHaveCount(0);
      // 削除で枠が空くので、残枠の表示も更新する。
      await expect(page.locator('#site-usage')).toHaveText('0 / 10 件');
    });

    test('テストサイトだけを削除したときは件数を添えない', async ({ page }) => {
      let current = listBody([PROD_ORG, SANDBOX_ORG]);
      stubOrganizations(() => ({ status: 200, body: current }));
      mock.on(deletePath(SANDBOX_ORG_ID), () => {
        current = listBody([PROD_ORG]);
        return { status: 200, body: { deleted_organization_ids: [SANDBOX_ORG_ID] } };
      });

      await page.goto('/mypage/');
      const sandbox = itemOf(page, SANDBOX_ORG_ID);
      await sandbox.getByRole('button', { name: /削除/ }).click();
      await confirmOf(sandbox).getByRole('button', { name: '削除する' }).click();

      await expect(page.locator('#list-status')).toHaveText('サイトを削除しました。');
      await expect(page.locator('.client-item')).toHaveCount(1);
      // テスト枠が空くので、テストサイトを再び選べるようになる。
      await expect(page.locator('#add-kind-sandbox')).toBeEnabled();
    });

    test('削除後の一覧再取得に失敗したら、完了ではなく取得エラーを残す', async ({ page }) => {
      // 削除自体は成功しているが、直後の再取得が落ちると画面は古い一覧のまま。
      // ここで「削除しました」を書くと、削除済みのカードが残ったまま完了と表示され、
      // しかも App.setStatus は className ごと差し替えるので取得エラーの理由まで消える。
      let listFails = false;
      stubOrganizations(() =>
        listFails ? { status: 500, body: { error: 'server_error' } } : { status: 200, body: DEFAULT_BODY }
      );
      mock.on(deletePath(PROD_ORG_ID), () => {
        listFails = true;
        return { status: 200, body: { deleted_organization_ids: [PROD_ORG_ID, SANDBOX_ORG_ID] } };
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();
      await confirmOf(prod).getByRole('button', { name: '削除する' }).click();

      const status = page.locator('#list-status');
      await expect(status).toHaveClass(/err/);
      await expect(status).toContainText('サイト情報の取得に失敗しました');
      await expect(status).not.toContainText('削除しました');
      // 画面は古い一覧のまま。利用者から見て「消えていない」状態と表示が食い違わないこと。
      await expect(page.locator('.client-item')).toHaveCount(2);
    });

    test('削除に失敗したら確認ブロック内に理由を出し、やり直せる状態に戻す', async ({ page }) => {
      stubDefaultList();
      mock.on(deletePath(PROD_ORG_ID), {
        status: 404,
        body: { error: 'not_found', error_description: '対象のサイトが見つかりません。' },
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();
      const confirm = confirmOf(prod);
      await confirm.getByRole('button', { name: '削除する' }).click();

      await expect(confirm.locator('[data-status="delete"]')).toHaveClass(/err/);
      await expect(confirm.locator('[data-status="delete"]')).toHaveText('対象のサイトが見つかりません。');
      await expect(confirm.getByRole('button', { name: '削除する' })).toBeEnabled();
      await expect(confirm.getByRole('button', { name: 'やめる' })).toBeEnabled();
      await expect(prod.getByRole('button', { name: /削除/ }).first()).toBeEnabled();
      // 一覧はそのまま（消えていない）。
      await expect(page.locator('.client-item')).toHaveCount(2);
      expect(listCalls()).toHaveLength(1);
    });

    test('削除中に 401 になったらログイン画面に戻す', async ({ page }) => {
      stubDefaultList();
      mock.on(deletePath(PROD_ORG_ID), { status: 401, body: { error: 'invalid_token' } });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      await prod.getByRole('button', { name: /削除/ }).click();
      await confirmOf(prod).getByRole('button', { name: '削除する' }).click();

      await expect(page.locator('#login-view')).toBeVisible();
      expect(await readSession(page, AT_KEY)).toBeNull();
    });
  });

  /**
   * Client 設定（redirect_uri / allowed_rp_ids）の編集。
   *
   * どちらの API も「配列を受け取ってリストごと全置換」する POST で、エラーは入力値ではなく
   * 「N 件目の…」という**位置**で返る（サーバが redirect_uri を反映するとログに user:pass@ が
   * 残るため）。したがって画面の行と送信配列の添字が 1:1 であることが仕様の要になる。
   * ここではその対応関係（順序・空欄の保持・削除後の詰め方）を固定する。
   */
  test.describe('Client 設定の編集', () => {
    test('現在値を行として表示し、既定では畳んでおく', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);

      const uris = sectionOf(prod, 'redirect_uris');
      await expect(uris.locator('.ci-count')).toHaveText('1 件');
      // 主用途は client_id / secret のコピーなので、編集欄は開くまで出さない。
      await expect(uris.locator('.row-list')).toBeHidden();

      await openSection(prod, 'redirect_uris');
      await expect(uris.locator('.row-input')).toHaveValue('https://shop.example.com/admin/ecauth/callback');
      await expect(uris.locator('.row-no')).toHaveText('1');

      const rpIds = await openSection(prod, 'allowed_rp_ids');
      await expect(rpIds.locator('.ci-count')).toHaveText('1 件');
      await expect(rpIds.locator('.row-input')).toHaveValue('shop.example.com');
    });

    test('0 件でも入力できるよう空の行を 1 つ出す', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const sandbox = itemOf(page, SANDBOX_ORG_ID);

      await expect(sectionOf(sandbox, 'redirect_uris').locator('.ci-count')).toHaveText('0 件');
      const section = await openSection(sandbox, 'redirect_uris');
      await expect(section.locator('.list-row')).toHaveCount(1);
      await expect(section.locator('.row-input')).toHaveValue('');
    });

    test('行を追加して保存すると、表示順どおりの配列で全置換する', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), (req) => ({
        status: 200,
        body: {
          id: PROD_ID,
          client_id: 'prod-client-id',
          redirect_uris: (req.json as { redirect_uris: string[] }).redirect_uris,
        },
      }));

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');

      await section.locator('.row-add').click();
      await expect(section.locator('.list-row')).toHaveCount(2);
      await section.locator('.row-input').nth(1).fill('https://shop.example.com/ecauth/callback');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      expect(mock.lastCallTo(redirectUrisPath(PROD_ID))!.json).toEqual({
        redirect_uris: [
          'https://shop.example.com/admin/ecauth/callback',
          'https://shop.example.com/ecauth/callback',
        ],
      });
      await expect(section.locator('.ci-count')).toHaveText('2 件');
    });

    test('行を削除すると番号を振り直し、他の行の入力途中の値は失わない', async ({ page }) => {
      stubOrganizations({
        status: 200,
        body: listBody([
          organization({
            ...PROD_ORG,
            clients: [
              client({
                ...PROD_ORG.clients[0],
                redirect_uris: [
                  'https://a.example.com/ecauth/callback',
                  'https://b.example.com/ecauth/callback',
                  'https://c.example.com/ecauth/callback',
                ],
              }),
            ],
          }),
        ]),
      });
      mock.on(redirectUrisPath(PROD_ID), (req) => ({
        status: 200,
        body: {
          id: PROD_ID,
          client_id: 'prod-client-id',
          redirect_uris: (req.json as { redirect_uris: string[] }).redirect_uris,
        },
      }));

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');

      // 3 行目を編集してから 1 行目を消す（未保存の編集が消えないこと）。
      await section.locator('.row-input').nth(2).fill('https://z.example.com/ecauth/callback');
      await section.locator('.row-del').nth(0).click();

      await expect(section.locator('.list-row')).toHaveCount(2);
      await expect(section.locator('.row-no')).toHaveText(['1', '2']);
      expect(await inputValuesOf(section)).toEqual([
        'https://b.example.com/ecauth/callback',
        'https://z.example.com/ecauth/callback',
      ]);

      await section.getByRole('button', { name: '保存' }).click();
      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      expect(mock.lastCallTo(redirectUrisPath(PROD_ID))!.json).toEqual({
        redirect_uris: ['https://b.example.com/ecauth/callback', 'https://z.example.com/ecauth/callback'],
      });
    });

    test('空欄の行も落とさずに送る（サーバのエラー位置と行番号を一致させるため）', async ({ page }) => {
      stubDefaultList();
      // 空要素はサーバ側が捨てるため、レスポンスは詰めた配列になる。
      mock.on(redirectUrisPath(SANDBOX_ID), {
        status: 200,
        body: {
          id: SANDBOX_ID,
          client_id: 'sandbox-client-id',
          redirect_uris: ['https://stg.shop.example.com/ecauth/callback'],
        },
      });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, SANDBOX_ORG_ID), 'redirect_uris');

      // 1 行目は空のまま、2 行目にだけ入力する。
      await section.locator('.row-add').click();
      await section.locator('.row-input').nth(1).fill('https://stg.shop.example.com/ecauth/callback');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      expect(mock.lastCallTo(redirectUrisPath(SANDBOX_ID))!.json).toEqual({
        redirect_uris: ['', 'https://stg.shop.example.com/ecauth/callback'],
      });
      // 保存後はサーバが返した配列（空要素を落としたもの）で描き直す。
      await expect(section.locator('.list-row')).toHaveCount(1);
      await expect(section.locator('.ci-count')).toHaveText('1 件');
    });

    test('保存後はサーバが正規化した値で描き直す', async ({ page }) => {
      stubDefaultList();
      // 実サーバは小文字化・Punycode 化・重複の畳み込みを行う。
      mock.on(allowedRpIdsPath(PROD_ID), {
        status: 200,
        body: { id: PROD_ID, client_id: 'prod-client-id', allowed_rp_ids: ['shop.example.com'] },
      });

      page.on('dialog', (dialog) => dialog.accept());

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'allowed_rp_ids');

      await section.locator('.row-input').nth(0).fill('SHOP.Example.COM');
      await section.locator('.row-add').click();
      await section.locator('.row-input').nth(1).fill('shop.example.com');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      await expect(section.locator('.list-row')).toHaveCount(1);
      await expect(section.locator('.row-input')).toHaveValue('shop.example.com');
      await expect(section.locator('.ci-count')).toHaveText('1 件');
    });

    test('422 は error_description をそのまま出し、入力は保持して直せるようにする', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), {
        status: 422,
        body: {
          error: 'invalid_redirect_uri',
          error_description: '2 件目の redirect_uri は https:// で始まる正しい URL を指定してください。',
          field: 'redirect_uris',
        },
      });

      await page.goto('/mypage/');
      const prod = itemOf(page, PROD_ORG_ID);
      const section = await openSection(prod, 'redirect_uris');

      await section.locator('.row-add').click();
      await section.locator('.row-input').nth(1).fill('http://insecure.example.com/ecauth/callback');
      await section.getByRole('button', { name: '保存' }).click();

      const status = section.locator('[data-status="section"]');
      await expect(status).toHaveClass(/err/);
      await expect(status).toHaveText('2 件目の redirect_uri は https:// で始まる正しい URL を指定してください。');

      // 入力は消さない。「2 件目」がそのまま 2 行目を指し続けること。
      expect(await inputValuesOf(section)).toEqual([
        'https://shop.example.com/admin/ecauth/callback',
        'http://insecure.example.com/ecauth/callback',
      ]);
      await expect(section.locator('.row-no')).toHaveText(['1', '2']);
      // 件数は保存できていないので変わらない。
      await expect(section.locator('.ci-count')).toHaveText('1 件');
      // 操作していないセクションにはエラーを出さない。
      await expect(sectionOf(prod, 'allowed_rp_ids').locator('[data-status="section"]')).toBeHidden();
    });

    test('エラー文言に HTML が含まれてもテキストとして描画する（XSS 回避）', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), {
        status: 422,
        body: {
          error: 'invalid_redirect_uri',
          error_description: '<img src=x onerror="window.__xss3=1">',
          field: 'redirect_uris',
        },
      });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');
      await section.getByRole('button', { name: '保存' }).click();

      const status = section.locator('[data-status="section"]');
      await expect(status).toContainText('<img src=x onerror=');
      expect(await status.locator('img').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __xss3?: number }).__xss3)).toBeUndefined();
    });

    test('RP ID の保存は確認ダイアログを挟み、取り消したら送らない', async ({ page }) => {
      stubDefaultList();
      mock.on(allowedRpIdsPath(PROD_ID), {
        status: 200,
        body: { id: PROD_ID, client_id: 'prod-client-id', allowed_rp_ids: [] },
      });

      let dialogMessage = '';
      page.on('dialog', (dialog) => {
        dialogMessage = dialog.message();
        return dialog.dismiss();
      });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'allowed_rp_ids');
      await section.locator('.row-del').nth(0).click();
      await section.getByRole('button', { name: '保存' }).click();

      expect(dialogMessage).toContain('登録済みのパスキーは使えなくなり');
      expect(mock.countTo(allowedRpIdsPath(PROD_ID))).toBe(0);
    });

    test('redirect_uri の保存は確認ダイアログを挟まない', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), {
        status: 200,
        body: {
          id: PROD_ID,
          client_id: 'prod-client-id',
          redirect_uris: ['https://shop.example.com/admin/ecauth/callback'],
        },
      });

      let dialogCount = 0;
      page.on('dialog', (dialog) => {
        dialogCount += 1;
        return dialog.dismiss();
      });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      expect(dialogCount).toBe(0);
      expect(mock.countTo(redirectUrisPath(PROD_ID))).toBe(1);
    });

    test('「取り消し」で保存前の値に戻し、API は呼ばない', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');

      await section.locator('.row-input').nth(0).fill('https://typo.example.com/');
      await section.locator('.row-add').click();
      await expect(section.locator('.list-row')).toHaveCount(2);

      await section.getByRole('button', { name: '取り消し' }).click();

      await expect(section.locator('.list-row')).toHaveCount(1);
      await expect(section.locator('.row-input')).toHaveValue('https://shop.example.com/admin/ecauth/callback');
      expect(mock.countTo(redirectUrisPath(PROD_ID))).toBe(0);
    });

    test('保存中はセクションの編集操作をロックする', async ({ page }) => {
      stubDefaultList();

      // 応答を保留し、リクエスト飛行中の画面状態を観測できるようにする。
      let release: () => void = () => {};
      const inFlight = new Promise<void>((resolve) => {
        release = resolve;
      });
      mock.on(redirectUrisPath(PROD_ID), async () => {
        await inFlight;
        return {
          status: 200,
          body: {
            id: PROD_ID,
            client_id: 'prod-client-id',
            redirect_uris: ['https://shop.example.com/admin/ecauth/callback'],
          },
        };
      });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');
      await section.locator('.row-save').click();

      // 送信ボディは「保存」を押した時点のスナップショット。飛行中に編集できてしまうと、
      // 送っていない変更が成功時の再描画で黙って消え、しかも「保存しました」と出る。
      await expect(section.locator('.row-save')).toBeDisabled();
      await expect(section.locator('.row-input').first()).toBeDisabled();
      await expect(section.locator('.row-del').first()).toBeDisabled();
      await expect(section.locator('.row-add')).toBeDisabled();
      await expect(section.locator('.row-cancel')).toBeDisabled();

      release();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/ok/);
      await expect(section.locator('.row-save')).toBeEnabled();
      await expect(section.locator('.row-input').first()).toBeEnabled();
      await expect(section.locator('.row-del').first()).toBeEnabled();
      await expect(section.locator('.row-add')).toBeEnabled();
      await expect(section.locator('.row-cancel')).toBeEnabled();
    });

    test('保存中に 401 になったらログイン画面に戻す', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), { status: 401, body: { error: 'invalid_token' } });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(page.locator('#login-view')).toBeVisible();
      expect(await readSession(page, AT_KEY)).toBeNull();
    });

    test('サーバが理由を返さない失敗は汎用メッセージにする', async ({ page }) => {
      stubDefaultList();
      mock.on(redirectUrisPath(PROD_ID), { status: 500, body: { error: 'server_error' } });

      await page.goto('/mypage/');
      const section = await openSection(itemOf(page, PROD_ORG_ID), 'redirect_uris');
      await section.getByRole('button', { name: '保存' }).click();

      await expect(section.locator('[data-status="section"]')).toHaveClass(/err/);
      await expect(section.locator('[data-status="section"]')).toContainText('保存に失敗しました');
      // 失敗しても編集を再開できる状態に戻ること。
      await expect(section.locator('.row-input').first()).toBeEnabled();
      await expect(section.locator('.row-add')).toBeEnabled();
      await expect(section.locator('.row-save')).toBeEnabled();
    });
  });

  /*
   * お支払い（EcAuthDocs#119）。GET /v1/account/billing で支払い方法の登録状況と当月の見込み額
   * （税抜）を出し、登録・管理は Stripe の Checkout / Customer Portal へ移る。
   * 見込み額は税抜で、消費税は請求時に Stripe の TaxRate で付くため「別途消費税」と明示する。
   */
  test.describe('お支払い', () => {
    const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test_e2e';
    const PORTAL_URL = 'https://billing.stripe.com/p/session/test_e2e';

    interface BillingClient {
      id: number;
      client_id: string;
      app_name: string;
      subject_type: string;
      monthly_active_users: number;
      free_tier_mau: number;
      billable_units: number;
      list_price_jpy: number;
      amount_jpy: number;
      is_billable: boolean;
      exempt_reason: string | null;
      custom_pricing: boolean;
    }

    function billingClient(overrides: Partial<BillingClient> & Pick<BillingClient, 'id' | 'client_id'>): BillingClient {
      return {
        app_name: 'EC-CUBE',
        subject_type: 'b2b',
        monthly_active_users: 0,
        free_tier_mau: 5,
        billable_units: 0,
        list_price_jpy: 0,
        amount_jpy: 0,
        is_billable: true,
        exempt_reason: null,
        custom_pricing: false,
        ...overrides,
      };
    }

    /** 本番 1（MAU 16 → 超過 11 人 × 100 円）+ テスト 1（請求対象外）。 */
    function billingBody(overrides: Record<string, unknown> = {}, estimate: Record<string, unknown> = {}) {
      return {
        payment_method_registered: false,
        payment_method_registered_at: null,
        has_stripe_customer: false,
        ...overrides,
        estimate: {
          year_month: '2026-10',
          as_of: '2026-10-02T05:30:00+00:00',
          subtotal_jpy: 1100,
          discount_jpy: 0,
          total_jpy: 1100,
          plan: { exempt: false, discount_percent: null, discount_jpy: null, custom_b2b_pricing: false, custom_b2c_pricing: false },
          organizations: [
            {
              organization_id: PROD_ORG_ID,
              code: 'shop-example-com',
              name: 'サンプル株式会社',
              is_sandbox: false,
              is_billable: true,
              amount_jpy: 1100,
              clients: [
                billingClient({
                  id: PROD_ID,
                  client_id: 'prod-client-id',
                  app_name: '本番サイト',
                  monthly_active_users: 16,
                  billable_units: 11,
                  list_price_jpy: 1100,
                  amount_jpy: 1100,
                }),
              ],
            },
            {
              organization_id: SANDBOX_ORG_ID,
              code: 'stg-shop-example-com',
              name: 'サンプル株式会社',
              is_sandbox: true,
              is_billable: false,
              amount_jpy: 0,
              clients: [
                billingClient({
                  id: SANDBOX_ID,
                  client_id: 'sandbox-client-id',
                  app_name: 'テストサイト',
                  monthly_active_users: 3,
                  is_billable: false,
                  exempt_reason: 'organization_not_billable',
                }),
              ],
            },
          ],
          ...estimate,
        },
      };
    }

    const REGISTERED = {
      payment_method_registered: true,
      // JST では 2026/10/1。
      payment_method_registered_at: '2026-09-30T16:00:00+00:00',
      has_stripe_customer: true,
    };

    function card(page: Page): Locator {
      return page.locator('#billing-card');
    }

    function billingGets(): RecordedRequest[] {
      return mock.callsTo(BILLING_PATH).filter((c) => c.method === 'GET');
    }

    /** Stripe の画面は対象外。遷移したことだけを確かめるため空ページで受ける。 */
    async function stubStripePages(page: Page): Promise<void> {
      for (const origin of ['https://checkout.stripe.com', 'https://billing.stripe.com']) {
        await page.route(`${origin}/**`, (route) =>
          route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body>stripe stub</body></html>' })
        );
      }
    }

    test('課金 API が無効（404）ならカードを出さず、サイト一覧はそのまま表示する', async ({ page }) => {
      stubDefaultList();

      await page.goto('/mypage/');

      await expect(page.locator('.client-item')).toHaveCount(2);
      expect(billingGets()).toHaveLength(1);
      await expect(card(page)).toBeHidden();
    });

    test('未登録なら「支払い方法を登録」を出し、見込み額を税抜・別途消費税で表示する', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });

      await page.goto('/mypage/');

      await expect(card(page)).toBeVisible();
      expect(authorizationOf(billingGets()[0])).toBe(`Bearer ${ACCESS_TOKEN}`);
      // Checkout から戻ったのでなければ Stripe と同期しない（refresh を付けない）。
      expect(new URL(billingGets()[0].url).searchParams.get('refresh')).toBeNull();

      await expect(card(page).locator('.bill-state')).toHaveText('支払い方法: 未登録');
      await expect(card(page).locator('#billing-checkout-btn')).toHaveText('支払い方法を登録');
      await expect(card(page).locator('#billing-portal-btn')).toHaveCount(0);

      await expect(card(page).locator('.bill-h')).toHaveText('2026 年 10 月の見込み額');
      await expect(card(page)).toContainText('10/2 14:30 時点の利用状況');
      // 割引が無ければ小計・割引の行は出さず、合計 1 行だけ。
      await expect(card(page).locator('.bill-row')).toHaveCount(1);
      await expect(card(page).locator('.bill-total')).toContainText('合計1,100 円（税抜・別途消費税）');
      await expect(card(page)).toContainText('請求時に消費税（10%）を加えます');
    });

    test('内訳はサイトごとに Client の MAU・無料枠・超過・金額と、請求しない理由を出す', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });

      await page.goto('/mypage/');
      const detail = card(page).locator('.bill-detail');
      await expect(detail.locator('.bill-org').first()).toBeHidden();
      await detail.locator('summary').click();

      const prod = detail.locator(`.bill-org[data-org-id="${PROD_ORG_ID}"]`);
      await expect(prod.locator('.obadge')).toHaveText('本番');
      await expect(prod.locator('.ci-code')).toHaveText('shop-example-com');
      await expect(prod.locator('.bill-amt')).toHaveText('1,100 円');
      await expect(prod.locator('tbody tr td')).toHaveText(['本番サイト管理者ログイン用', '16', '5', '11', '1,100 円']);

      const sandbox = detail.locator(`.bill-org[data-org-id="${SANDBOX_ORG_ID}"]`);
      await expect(sandbox.locator('.obadge')).toHaveText('テスト');
      await expect(sandbox.locator('.bill-exempt')).toHaveText('テストサイトは無料');
      // 料金表どおりでも 0 円なら「通常 …」は出さない。
      await expect(sandbox.locator('.bill-list')).toHaveCount(0);
    });

    test('初月無料の Client は理由と、通常ならかかった金額を出す', async ({ page }) => {
      stubDefaultList();
      const body = billingBody({}, { subtotal_jpy: 0, total_jpy: 0 });
      const prodOrg = (body.estimate.organizations as Array<Record<string, unknown>>)[0];
      prodOrg.amount_jpy = 0;
      prodOrg.clients = [
        billingClient({
          id: PROD_ID,
          client_id: 'prod-client-id',
          app_name: '本番サイト',
          monthly_active_users: 16,
          billable_units: 11,
          list_price_jpy: 1100,
          amount_jpy: 0,
          is_billable: false,
          exempt_reason: 'first_month',
        }),
      ];
      mock.on(BILLING_PATH, { status: 200, body });

      await page.goto('/mypage/');
      await card(page).locator('.bill-detail summary').click();

      const prod = card(page).locator(`.bill-org[data-org-id="${PROD_ORG_ID}"]`);
      await expect(prod.locator('.bill-exempt')).toHaveText('初月無料');
      await expect(prod.locator('.bill-list')).toHaveText('通常 1,100 円');
      await expect(card(page).locator('.bill-total')).toContainText('合計0 円');
    });

    test('割引があれば小計・割引・合計の 3 行に分ける', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, {
        status: 200,
        body: billingBody({}, {
          subtotal_jpy: 1100,
          discount_jpy: 110,
          total_jpy: 990,
          plan: { exempt: false, discount_percent: 10, discount_jpy: null, custom_b2b_pricing: false, custom_b2c_pricing: false },
        }),
      });

      await page.goto('/mypage/');

      const rows = card(page).locator('.bill-row');
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toHaveText('小計1,100 円');
      await expect(rows.nth(1)).toHaveText('割引（10%）−110 円');
      await expect(rows.nth(2)).toContainText('合計990 円');
    });

    test('アカウントが請求対象外なら、その旨だけを出して金額と内訳は出さない', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, {
        status: 200,
        body: billingBody({}, {
          subtotal_jpy: 0,
          total_jpy: 0,
          plan: { exempt: true, discount_percent: null, discount_jpy: null, custom_b2b_pricing: false, custom_b2c_pricing: false },
        }),
      });

      await page.goto('/mypage/');

      await expect(card(page).locator('.bill-exempt-all')).toHaveText('お客様のアカウントは請求対象外のため、利用料はかかりません。');
      await expect(card(page).locator('.bill-totals')).toHaveCount(0);
      await expect(card(page).locator('.bill-detail')).toHaveCount(0);
    });

    test('「支払い方法を登録」で Checkout を作らせ、返った URL へ移る', async ({ page }) => {
      await stubStripePages(page);
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });
      mock.on(CHECKOUT_PATH, { status: 200, body: { url: CHECKOUT_URL } });

      await page.goto('/mypage/');
      await card(page).locator('#billing-checkout-btn').click();
      await page.waitForURL(CHECKOUT_URL);

      const calls = mock.callsTo(CHECKOUT_PATH);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('POST');
      expect(authorizationOf(calls[0])).toBe(`Bearer ${ACCESS_TOKEN}`);
    });

    test('Checkout を作れなければボタンを戻してエラーを出す', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });
      mock.on(CHECKOUT_PATH, { status: 500, body: { error: 'server_error' } });

      await page.goto('/mypage/');
      const btn = card(page).locator('#billing-checkout-btn');
      await btn.click();

      await expect(card(page).locator('#billing-status')).toHaveClass(/err/);
      await expect(card(page).locator('#billing-status')).toContainText('お支払いの画面を開けませんでした');
      await expect(btn).toBeEnabled();
      await expect(btn).toHaveText('支払い方法を登録');
      await expect(page).toHaveURL(/\/mypage\/$/);
    });

    test('https でない URL が返っても移らない', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });
      mock.on(CHECKOUT_PATH, { status: 200, body: { url: 'javascript:alert(1)' } });

      await page.goto('/mypage/');
      await card(page).locator('#billing-checkout-btn').click();

      await expect(card(page).locator('#billing-status')).toHaveClass(/err/);
      await expect(page).toHaveURL(/\/mypage\/$/);
    });

    test('登録済みなら登録日と「支払い情報を管理」を出し、Customer Portal へ移る', async ({ page }) => {
      await stubStripePages(page);
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody(REGISTERED) });
      mock.on(PORTAL_PATH, { status: 200, body: { url: PORTAL_URL } });

      await page.goto('/mypage/');

      await expect(card(page).locator('.bill-state')).toHaveText('支払い方法: 登録済み（2026/10/1 登録）');
      await expect(card(page).locator('#billing-checkout-btn')).toHaveCount(0);
      await card(page).locator('#billing-portal-btn').click();
      await page.waitForURL(PORTAL_URL);

      const calls = mock.callsTo(PORTAL_PATH);
      expect(calls).toHaveLength(1);
      expect(calls[0].method).toBe('POST');
    });

    test('Portal が 409（支払い方法なし）なら理由を出し、登録ボタンに切り替える', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody(REGISTERED) });
      mock.on(PORTAL_PATH, {
        status: 409,
        body: { error: 'no_payment_method', error_description: '支払い方法が登録されていません。' },
      });

      await page.goto('/mypage/');
      await card(page).locator('#billing-portal-btn').click();

      await expect(card(page).locator('#billing-status')).toHaveText('支払い方法が登録されていません。');
      await expect(card(page).locator('.bill-state')).toHaveText('支払い方法: 未登録');
      await expect(card(page).locator('#billing-checkout-btn')).toBeVisible();
    });

    test('Checkout から戻ったら refresh=1 で取り直し、完了を伝えて URL から印を消す', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody(REGISTERED) });

      await page.goto('/mypage/?billing=setup_complete');

      await expect(card(page).locator('#billing-notice')).toHaveClass(/ok/);
      await expect(card(page).locator('#billing-notice')).toHaveText('支払い方法を登録しました。');
      expect(billingGets()).toHaveLength(1);
      expect(new URL(billingGets()[0].url).searchParams.get('refresh')).toBe('1');
      await expect(page).toHaveURL(/\/mypage\/$/);

      // 再読み込みでは同期も完了表示も繰り返さない。
      await page.reload();
      await expect(card(page).locator('.bill-state')).toBeVisible();
      expect(billingGets()).toHaveLength(2);
      expect(new URL(billingGets()[1].url).searchParams.get('refresh')).toBeNull();
      await expect(card(page).locator('#billing-notice')).toBeHidden();
    });

    test('戻った直後でもまだ未登録なら、反映待ちであることを伝える', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });

      await page.goto('/mypage/?billing=setup_complete');

      await expect(card(page).locator('#billing-notice')).toHaveClass(/info/);
      await expect(card(page).locator('#billing-notice')).toContainText('反映に時間がかかっています');
      // 案内どおり再読み込みしたら、もう一度 Stripe と同期できるよう印を残す。
      await expect(page).toHaveURL(/\/mypage\/\?billing=setup_complete$/);
      await page.reload();
      await expect(card(page).locator('#billing-notice')).toBeVisible();
      expect(billingGets()).toHaveLength(2);
      expect(new URL(billingGets()[1].url).searchParams.get('refresh')).toBe('1');
    });

    test('戻った直後の同期に失敗したら印を残し、再読み込みで同期し直す', async ({ page }) => {
      stubDefaultList();
      let fail = true;
      mock.on(BILLING_PATH, () => (fail
        ? { status: 500, body: { error: 'server_error' } }
        : { status: 200, body: billingBody(REGISTERED) }));

      await page.goto('/mypage/?billing=setup_complete');
      await expect(card(page).locator('#billing-status')).toHaveClass(/err/);
      await expect(page).toHaveURL(/\/mypage\/\?billing=setup_complete$/);

      fail = false;
      await page.reload();
      await expect(card(page).locator('#billing-notice')).toHaveText('支払い方法を登録しました。');
      expect(new URL(billingGets()[1].url).searchParams.get('refresh')).toBe('1');
      await expect(page).toHaveURL(/\/mypage\/$/);
    });

    test('Checkout を取り消して戻ったら、その旨だけを伝えて同期はしない', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 200, body: billingBody() });

      await page.goto('/mypage/?billing=setup_cancelled');

      await expect(card(page).locator('#billing-notice')).toHaveText('支払い方法の登録を取り消しました。');
      expect(new URL(billingGets()[0].url).searchParams.get('refresh')).toBeNull();
      await expect(page).toHaveURL(/\/mypage\/$/);
    });

    test('取得に失敗してもサイト一覧は表示し、カードにエラーを出す', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 500, body: { error: 'server_error' } });

      await page.goto('/mypage/');

      await expect(page.locator('.client-item')).toHaveCount(2);
      await expect(card(page)).toBeVisible();
      await expect(card(page).locator('#billing-status')).toHaveClass(/err/);
      await expect(card(page).locator('#billing-checkout-btn')).toHaveCount(0);
    });

    test('401 ならトークンを破棄してログイン画面に戻す', async ({ page }) => {
      stubDefaultList();
      mock.on(BILLING_PATH, { status: 401, body: { error: 'invalid_token' } });

      await page.goto('/mypage/');

      await expect(page.locator('#login-view')).toBeVisible();
      expect(await readSession(page, AT_KEY)).toBeNull();
    });

    test('課金が先に 401 で返ったら、遅れて成功した一覧でログイン前の画面に戻さない', async ({ page }) => {
      // 一覧と課金は並行して取る。課金の 401 でログイン画面に戻した後に一覧の成功が届いても、
      // 一覧を描き直してはいけない（トークンは消えているのに画面だけ残る）。
      let billingAnswered!: () => void;
      const answered = new Promise<void>((resolve) => { billingAnswered = resolve; });
      // stubOrganizations の list は同期関数なので、遅らせるためにパスへ直接登録する。
      mock.on(ORGANIZATIONS_PATH, async () => {
        await answered;
        await new Promise((r) => setTimeout(r, 300));
        return { status: 200, body: DEFAULT_BODY };
      });
      // 一覧の応答をページの JS が処理し終えた印。モック側で返した時点ではまだ描画前なので、
      // 一覧の res.json() が解決した後のマクロタスクで立てる（loadSites の続きはその前の
      // マイクロタスクで同期的に走り終える）。
      await page.addInitScript(() => {
        const original = window.fetch.bind(window);
        window.fetch = async (...args: Parameters<typeof fetch>) => {
          const res = await original(...args);
          const url = args[0] instanceof Request ? args[0].url : String(args[0]);
          if (new URL(url).pathname === '/v1/account/organizations') {
            const json = res.json.bind(res);
            res.json = async () => {
              try {
                return await json();
              } finally {
                setTimeout(() => { (window as unknown as { __listHandled?: boolean }).__listHandled = true; }, 0);
              }
            };
          }
          return res;
        };
      });
      mock.on(BILLING_PATH, () => {
        billingAnswered();
        return { status: 401, body: { error: 'invalid_token' } };
      });

      await page.goto('/mypage/');
      await expect(page.locator('#login-view')).toBeVisible();
      await page.waitForFunction(() => (window as unknown as { __listHandled?: boolean }).__listHandled === true);

      await expect(page.locator('#login-view')).toBeVisible();
      await expect(page.locator('#app-view')).toBeHidden();
      await expect(page.locator('.client-item')).toHaveCount(0);
      expect(await readSession(page, AT_KEY)).toBeNull();
    });

    test('アプリ名やサイトコードに HTML が含まれてもテキストとして描画する（XSS 回避）', async ({ page }) => {
      stubDefaultList();
      const body = billingBody();
      const prodOrg = (body.estimate.organizations as Array<Record<string, unknown>>)[0];
      prodOrg.code = '<img src=x onerror="window.__xssb1=1">';
      prodOrg.clients = [
        billingClient({ id: PROD_ID, client_id: 'prod-client-id', app_name: '<img src=x onerror="window.__xssb2=1">' }),
      ];
      mock.on(BILLING_PATH, { status: 200, body });

      await page.goto('/mypage/');
      await card(page).locator('.bill-detail summary').click();

      await expect(card(page).locator('.bill-app').first()).toHaveText('<img src=x onerror="window.__xssb2=1">管理者ログイン用');
      expect(await card(page).locator('img').count()).toBe(0);
      expect(await page.evaluate(() => (window as unknown as { __xssb1?: number; __xssb2?: number }).__xssb1)).toBeUndefined();
      expect(await page.evaluate(() => (window as unknown as { __xssb2?: number }).__xssb2)).toBeUndefined();
    });
  });
});
