---
title: "お客様ログイン用の設定 — EcAuth 導入ガイド"
heading: "お客様ログイン用の設定"
description: "ショップの会員がパスキーでログインできるようにする手順。お客様用の Client ID / Client Secret の設定、動作の確認、お客様への案内までを説明します。"
lead: "ショップの会員が、パスキーでログインできるようにします。「管理者ログイン用の設定」が済んでから行ってください。"
url: /guide/customer/
layout: guide
printable: true
---
<div class="guide-note">

**設定画面に「お客様用の接続設定」があるプラグインが必要です。** 欄が見当たらないときは、プラグインを新しいバージョンに更新してください。4.0 系 / 4.1 系のプラグインは、お客様ログインにまだ対応していません。

</div>

## 手順 1. 会員登録の確認メール（仮会員）を有効にする

パスワードを決めずにパスキーだけで会員登録できるようにするには、会員登録のときに確認メールを送る設定が必要です。無効のままでも、登録済みの会員はパスキーを使えます。

- **4 系**: 「設定 > 店舗設定 > 基本設定」の「仮会員機能」を有効にします（初めから有効です）。
- **2 系**: 「システム設定 > パラメーター設定」の `CUSTOMER_CONFIRM_MAIL` を `true` にします（初めは `false` です）。

## 手順 2. マイページでお客様用の Client ID と Client Secret を確認する

[マイページ](/mypage/)の「サイト一覧」で、<strong>「本番」と付いたサイトの「お客様ログイン用」</strong>を使います。

- お客様ログイン用の Client ID には `-front-` が入っています。
- 管理者ログイン用とは別の値です。取り違えないようにしてください。
- 「お客様ログイン用」が「まだありません」と表示されているサイトは、その場で追加できます。

<figure class="guide-figure">
<img src="/images/guide/mypage-sites.png" alt="マイページのサイト一覧。「本番」と付いたサイトに、管理者ログイン用とお客様ログイン用の Client ID と Client Secret が並ぶ" width="1640" height="1890" loading="lazy">
<figcaption>マイページのサイト一覧。下の「お客様ログイン用」の値を使います（Client ID などは見本です）</figcaption>
</figure>

## 手順 3. お客様用の Client ID と Client Secret を設定する

管理者ログイン用と同じ設定画面を開きます（4 系は「設定 > EcAuth > EcAuth 設定」、2 系は「オーナーズストア > プラグイン管理」の「プラグイン設定」）。

1. 「お客様用 Client ID」と「お客様用 Client Secret」に、手順 2 の値を貼り付けます。
2. 「登録」を押します。「設定を保存しました。」と表示されます。

<figure class="guide-figure guide-figure-wide">
<img src="/images/guide/eccube4-config-front.png" alt="4 系の EcAuth 設定画面。「お客様用の接続設定」に、お客様用 Client ID とお客様用 Client Secret の欄がある" width="2060" height="582" loading="lazy">
<figcaption>4 系の「お客様用の接続設定」（Client ID は見本です）。2 系は、同じ表の「お客様用」の欄です</figcaption>
</figure>

保存すると、ショップのログイン画面とマイページにパスキーの項目が表示されます。標準のテンプレートを使っている店舗は、テンプレートの編集は要りません。

## 手順 4. ショップの画面で確かめる

テスト用の会員で、お客様と同じ操作をします。

1. ショップのログイン画面で、メールアドレスとパスワードを入力してログインします。
2. 「パスキーを設定して、次からのログインを簡単にしましょう」と表示されたら、「パスキーを設定する」を押し、端末で確認します。表示されないときは、マイページの「パスキー」から「パスキーを追加」を押します。
3. ログアウトし、ログイン画面の「パスキーでログイン」でログインできることを確かめます。

<figure class="guide-figure guide-figure-narrow guide-figure-print">
<img src="/images/guide/eccube4-customer-setup-prompt.png" alt="ログインした直後の案内。「パスキーを設定して、次からのログインを簡単にしましょう」の下に、「パスキーを設定する」と「今はしない」のボタンがある" width="480" height="349" loading="lazy">
<figcaption>ログインした直後に出る案内（メールアドレスは見本です）</figcaption>
</figure>

<figure class="guide-figure">
<img src="/images/guide/eccube4-customer-passkey-registered.png" alt="4 系のマイページの「パスキー」。登録したパスキーが 1 件並び、「削除」と「パスキーを追加」のボタンがある" width="1150" height="573" loading="lazy">
<figcaption>マイページの「パスキー」（4 系）。登録したパスキーが並びます</figcaption>
</figure>

<div class="guide-figure-pair">
<figure class="guide-figure">
<img src="/images/guide/eccube4-customer-login.png" alt="4 系のショップのログイン画面。「ログイン」ボタンの下に「パスキーでログイン」ボタンがある" width="1150" height="686" loading="lazy">
<figcaption>4 系のログイン画面</figcaption>
</figure>
<figure class="guide-figure">
<img src="/images/guide/eccube2-customer-login.png" alt="2 系のショップのログイン画面。「ログイン」ボタンの下に「パスキーでログイン」ボタンがある" width="780" height="687" loading="lazy">
<figcaption>2 系のログイン画面</figcaption>
</figure>
</div>

<div class="guide-note">

管理者のパスキーを登録した端末で試すと、パスキーを選ぶ画面に管理者用のものも並びます。**会員のメールアドレスが表示されているパスキー**を選んでください。

</div>

## 手順 5. お客様に案内する

お客様には「[パスキーの設定方法（お客様向け）](/guide/passkey/)」をご利用ください。印刷して商品に同梱する、メールマガジンやお知らせから URL を案内する、といった使い方ができます。

お客様がパスキーを設定するきっかけは、次の 3 つです。

- パスワードでログインした直後に表示される案内
- マイページの「パスキー」
- 新規会員登録の「パスワードを決めずに、パスキーで登録する」（手順 1 が有効な店舗）

## 知っておくこと

- **パスワードでのログインは残ります。** パスキーを設定していないお客様や、パスキーを使えない端末のお客様は、これまでどおりログインできます。
- **お客様用 Client ID を別の値に変えると、会員が登録したパスキーは使えなくなります。** 設定を保存したあとは書き換えないでください。
- **テンプレートを作り替えている店舗**や、**CDN・ロードバランサーを使っている店舗**は、追加の確認が要ります。プラグインの README（[4 系](https://github.com/EcAuth/ec-cube4-ecauth#readme) / [2 系](https://github.com/EcAuth/ec-cube2-ecauth#readme)）をご覧ください。
- **料金。** お客様ログインは、月 50 人まで無料です。くわしくは[料金](/pricing/)をご覧ください。

## うまくいかないとき

| 起きていること | 確かめること |
|---|---|
| 「これは管理者用の Client ID です。」 | `-front-` が入っている、お客様ログイン用の Client ID を貼り付けます。 |
| 「管理者用とは別のショップの Client ID です。」 | マイページで、管理者用と同じサイトの「お客様ログイン用」の値を使います。 |
| ショップのログイン画面に「パスキーでログイン」が出ない | お客様用の Client ID と Client Secret の両方を保存したか、`https://` で開いているかを確かめます。 |
| マイページに「パスキー」が出ない | マイページのメニューを作り替えている場合は、プラグインの README の方法でリンクを足します。 |
| 「選択したパスキーは、お客様のログインには使えません。」 | 管理者用のパスキーを選んでいます。会員のメールアドレスが表示されているものを選びます。 |
