---
title: "管理者ログイン用の設定 — EcAuth 導入ガイド"
heading: "管理者ログイン用の設定"
description: "EC-CUBE の管理画面にパスキーでログインできるようにする手順。EcAuth への申し込み、Client ID / Client Secret の確認、プラグインの設定、管理者のパスキー登録までを説明します。"
lead: "EC-CUBE の管理画面に、パスキーでログインできるようにします。手順は 7 つです。"
url: /guide/admin/
layout: guide
printable: true
---
<div class="guide-note">

**この設定では、パスキーを 2 回登録します。** 1 回目は EcAuth のマイページに入るためのもの（手順 2）、2 回目は EC-CUBE の管理画面に入るためのもの（手順 6）です。別々のものなので、両方とも登録してください。

</div>

## 手順 1. EcAuth に申し込む

[申し込みフォーム](/signup/)を開いて入力し、「申し込む」を押します。

| 項目 | 入力する内容 |
|---|---|
| メールアドレス | 確認メールが届きます。マイページのログインにも使います。 |
| 組織名（会社名）、ご担当者名 | 請求書やサポートの宛名に使います。 |
| 本番サイト URL | **普段、管理画面を開くときと同じ形**で入力します（`https://` で始め、`www` の有無もそろえる）。公開前のサイトは、予定しているドメインを入力します。 |
| テストサイト URL | 検証用のサイトがある場合だけ入力します。あとから追加できます。 |
| ご利用の EC プラットフォーム | **EC-CUBE 2 系の店舗は「EC-CUBE 2 系」を選びます。** 初めは「EC-CUBE 4 系」が選ばれています。 |

<figure class="guide-figure guide-figure-narrow">
<img src="/images/guide/signup-form.png" alt="申し込みフォーム。メールアドレス、組織名、ご担当者名、本番サイト URL、テストサイト URL、ご利用の EC プラットフォームの欄がある" width="1040" height="2254" loading="lazy">
<figcaption>申し込みフォーム</figcaption>
</figure>

## 手順 2. 確認メールから登録を完了する

1. 「【EcAuth】お申し込み確認のお願い」というメール（差出人 `noreply@ec-auth.io`）が届きます。**24 時間以内**に、メールの「お申し込みを確認する」を開きます。
2. 開いたページで「登録を確定する」を押します。
3. 続けて「パスキーを登録する」を押します。ページが切り替わるので、もう一度「パスキーを登録する」を押し、端末の案内に沿って指紋・顔・PIN などで確認します。ここは **30 分以内**に済ませてください。
4. 「パスキーを登録しました。マイページに移動します…」と表示され、マイページが開きます。

ここで登録したパスキーは、EcAuth のマイページに入るためのものです。

## 手順 3. マイページで Client ID と Client Secret を確認する

[マイページ](/mypage/)の「サイト一覧」で、<strong>「本番」と付いたサイトの「管理者ログイン用」</strong>を使います。

- Client ID は「コピー」で写せます。管理者ログイン用の Client ID には `-front-` が入りません（入っているものはお客様ログイン用です）。
- Client Secret は「表示」または「コピー」で確認できます。

このあとの手順 5 で貼り付けるので、ページを開いたままにしておきます。

<figure class="guide-figure">
<img src="/images/guide/mypage-sites.png" alt="マイページのサイト一覧。「本番」と付いたサイトに、管理者ログイン用とお客様ログイン用の Client ID と Client Secret が並ぶ" width="1640" height="1890" loading="lazy">
<figcaption>マイページのサイト一覧。上の「管理者ログイン用」の値を使います（Client ID などは見本です）</figcaption>
</figure>

## 手順 4. プラグインをインストールして有効にする

EC-CUBE のバージョンに合うプラグインを、オーナーズストアから入手します（無料）。

| EC-CUBE | プラグイン | インストールする場所 |
|---|---|---|
| 4.2 系 / 4.3 系 | [EcAuth プラグイン（4.2/4.3系）](https://www.ec-cube.net/products/detail.php?product_id=3557) | 管理画面「オーナーズストア > プラグイン > プラグイン一覧」からインストールし、有効にします。 |
| 4.0 系 / 4.1 系 | [EcAuth プラグイン（4.0/4.1系）](https://www.ec-cube.net/products/detail.php?product_id=3581) | [EC-CUBE 公式の案内](https://doc4.ec-cube.net/plugin_eccube40)にならい、ファイルをダウンロードしてコマンドラインでインストールすることをおすすめします。 |
| 2.17 系 / 2.25 系 | [EcAuth プラグイン（2.17/2.25系）](https://www.ec-cube.net/products/detail.php?product_id=3570) | 管理画面「オーナーズストア > プラグイン管理」でファイルをアップロードしてインストールし、「有効にする」にチェックを入れます。 |

## 手順 5. Client ID と Client Secret を設定する

**4 系**: 管理画面の「設定 > EcAuth > EcAuth 設定」を開きます。<br>
**2 系**: 「オーナーズストア > プラグイン管理」の一覧で、EcAuth の「プラグイン設定」を押します（小さな画面が開きます）。

1. 「管理者用 Client ID」と「管理者用 Client Secret」に、手順 3 の値を貼り付けます。
2. そのほかの欄（EcAuth URL、RP ID など）は空のままにします。
3. 「登録」を押します。「設定を保存しました。」と表示されます。
4. **「次のステップ」に「パスキーを登録する」ボタンが出ていることを確かめます。** 出ていないときは Client Secret が保存されていません。もう一度貼り付けて「登録」を押してください。

<figure class="guide-figure guide-figure-wide">
<img src="/images/guide/eccube4-config-admin.png" alt="4 系の EcAuth 設定画面。「EcAuth 接続設定」に、管理者用 Client ID と管理者用 Client Secret の欄がある" width="2060" height="400" loading="lazy">
<figcaption>4 系の設定画面（Client ID は見本です）</figcaption>
</figure>

<figure class="guide-figure">
<img src="/images/guide/eccube2-config.png" alt="2 系のプラグイン設定画面。管理者用 Client ID、管理者用 Client Secret、お客様用 Client ID、お客様用 Client Secret の欄が並ぶ" width="1120" height="665" loading="lazy">
<figcaption>2 系の設定画面。上の 2 つの欄に貼り付けます（Client ID は見本です）</figcaption>
</figure>

<figure class="guide-figure guide-figure-wide">
<img src="/images/guide/eccube4-config-next-step.png" alt="保存したあとの「次のステップ」。「接続設定が完了しました」の説明と「パスキーを登録する」ボタンがある" width="2060" height="266" loading="lazy">
<figcaption>保存すると「次のステップ」にボタンが出ます（4 系の画面）</figcaption>
</figure>

<div class="guide-note">

プラグインのバージョンによっては、欄の名前が「Client ID」「Client Secret」です。同じように、管理者ログイン用の値を貼り付けてください。

</div>

## 手順 6. 管理者のパスキーを登録する

パスキーは**管理者ごと**に登録します。管理画面を使う人それぞれが、自分のログイン ID でログインして行ってください。

1. 手順 5 の「パスキーを登録する」を押します。メニューからは、4 系は「設定 > EcAuth > パスキー管理」、2 系は「基本情報管理 > パスキー管理」です。
2. 「パスキーを追加」を押します。
3. 「パスワード確認」が出るので、管理画面のパスワードを入力して「確認」を押します。
4. 端末の案内に沿って、指紋・顔・PIN などで確認します。
5. 「パスキーを登録しました。」と表示されたら完了です。

<figure class="guide-figure guide-figure-wide">
<img src="/images/guide/eccube4-passkey-list.png" alt="4 系のパスキー管理画面。「登録済みパスキー」の右に「パスキーを追加」ボタンがある" width="2060" height="284" loading="lazy">
<figcaption>パスキー管理の画面（4 系）。右上の「パスキーを追加」を押します</figcaption>
</figure>

<figure class="guide-figure guide-figure-narrow guide-figure-print">
<img src="/images/guide/eccube4-passkey-password.png" alt="「パスワード確認」の画面。パスワードの入力欄と「キャンセル」「確認」ボタンがある" width="800" height="436" loading="lazy">
<figcaption>管理画面のパスワードを入力します（4 系の画面）</figcaption>
</figure>

登録した直後は、一覧にパスキーが表示されません。手順 7 のとおりパスキーでログインすると表示されます。

## 手順 7. パスキーでログインできるか確かめる

1. 管理画面からログアウトします。
2. ログイン画面の「パスキーでログイン」を押し、端末で確認します。
3. 管理画面が開けば完了です。

<div class="guide-figure-pair">
<figure class="guide-figure">
<img src="/images/guide/eccube4-admin-login.png" alt="4 系の管理画面のログイン画面。「ログイン」ボタンの下に「パスキーでログイン」ボタンがある" width="712" height="872" loading="lazy">
<figcaption>4 系のログイン画面</figcaption>
</figure>
<figure class="guide-figure">
<img src="/images/guide/eccube2-admin-login.png" alt="2 系の管理画面のログイン画面。「LOGIN」ボタンの下に「パスキーでログイン」ボタンがある" width="1112" height="514" loading="lazy">
<figcaption>2 系のログイン画面</figcaption>
</figure>
</div>

パスワードでのログインも、これまでどおり使えます。

## 知っておくこと

- **端末が複数ある場合。** パスキーは、登録に使った端末か、その端末のパスワード管理機能（iCloud キーチェーン、Google パスワードマネージャーなど）に保存されます。普段使う端末が複数あるときは、それぞれの端末でログインして「パスキーを追加」しておくと確実です。
- **テストサイトで先に試す場合。** テストサイトには、マイページで「テスト」と付いたサイトの Client ID / Client Secret を設定します。本番サイトとは値が違い、登録したパスキーも引き継がれません。本番サイトでは、本番の値を設定してパスキーを登録し直します。
- **Client ID を変えると、登録済みのパスキーは使えなくなります。** 設定を保存したあとは、Client ID を書き換えないでください。
- **パスワードでのログインを止めたい場合。** 管理者全員がパスキーを登録したあとで、パスワード認証を無効にできます。方法は、設定画面の「管理画面のパスワード認証」に表示されます。

## うまくいかないとき

| 起きていること | 確かめること |
|---|---|
| 確認メールが届かない | 迷惑メールのフォルダを確認します。 |
| マイページにパスキーでログインできない | ログイン画面の「パスキーが使えない方はこちら」から、メールでログイン用のリンクを受け取れます。 |
| 「Client ID に対応するテナントが見つかりませんでした。」 | Client ID が途中で切れていないか確かめ、マイページの「コピー」で写し直します。 |
| 「これはお客様用の Client ID です。」 | `-front-` が入っていない、管理者ログイン用の Client ID を貼り付けます。 |
| 設定を保存しても「パスキーを登録する」ボタンが出ない | Client Secret が保存されていません。貼り付け直して「登録」を押します。 |
| ログイン画面に「パスキーでログイン」が出ない | `https://` で始まる URL で開いているか、ブラウザが最新かを確かめます。 |
| パスキーの登録やログインが失敗する | 管理画面を開いている URL が、申し込みのときの本番サイト URL と同じか（`www` の有無も）確かめ、同じ URL で開き直します。サイトの URL そのものが変わった場合は、マイページでそのサイトの「コールバック URL」と「パスキーのドメイン」を確認します。 |
| 「パスキーが見つからないか、認証がキャンセルされました。」 | 端末の確認を途中でやめたときにも表示されます。もう一度「パスキーでログイン」を押します。それでも同じなら、その端末にパスキーが登録されていません。パスワードでログインし、手順 6 でパスキーを追加します。 |
| 登録したのに、パスキー管理の一覧に出ない | 一度ログアウトし、「パスキーでログイン」でログインし直すと表示されます。 |
