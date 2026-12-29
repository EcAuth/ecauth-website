---
title: "導入ガイド — EcAuth"
heading: "導入ガイド"
description: "EcAuth の導入ガイド。申し込みから EC-CUBE プラグインの設定、パスキーの登録までを手順どおりに説明します。お客様に配るパスキーの設定方法の案内もあります。"
lead: "申し込みから、パスキーでログインできるようになるまでの手順です。どのページも A4 で印刷できます。"
url: /guide/
layout: guide
---
<div class="guide-cards">
<a class="guide-card" href="/guide/admin/">
<span class="guide-card-kind">店舗の設定（はじめに行う）</span>
<strong>管理者ログイン用の設定</strong>
<span>EC-CUBE の管理画面に、パスキーでログインできるようにします。申し込み、プラグインのインストール、管理者のパスキー登録まで。</span>
</a>
<a class="guide-card" href="/guide/customer/">
<span class="guide-card-kind">店舗の設定（必要な場合）</span>
<strong>お客様ログイン用の設定</strong>
<span>ショップの会員が、パスキーでログインできるようにします。管理者ログイン用の設定が済んでから行います。</span>
</a>
<a class="guide-card" href="/guide/passkey/">
<span class="guide-card-kind">お客様に配る案内</span>
<strong>パスキーの設定方法（お客様向け）</strong>
<span>会員のお客様に、パスキーの設定とログインの方法を説明するための案内です。印刷して配るか、ページの URL をお知らせください。</span>
</a>
</div>

## はじめる前に確認すること

- **サイトが https で公開されていること。** パスキーは https のサイトでだけ使えます。
- **EC-CUBE のバージョン。** 管理者ログインは 4.0〜4.3 系と 2.17 / 2.25 系、お客様ログインは 4.2 / 4.3 系と 2.17 / 2.25 系に対応しています。プラグインはバージョンごとに分かれています。
- **管理画面を開くときの URL。** `www` の有無を含めて、普段使っている URL を控えておきます。申し込みのときに入力します。
- **パスキーを使える端末。** 指紋認証・顔認証・画面ロックの暗証番号（PIN）を設定した PC やスマートフォンです。

## 全体の流れ

1. EcAuth に申し込み、確認メールから登録を完了する
2. マイページで Client ID と Client Secret を確認する
3. EC-CUBE にプラグインをインストールし、Client ID と Client Secret を設定する
4. 管理者がそれぞれ、自分のパスキーを登録する
5. お客様にもパスキーを使ってもらう場合は、お客様ログイン用の設定をする

1〜4 は「[管理者ログイン用の設定](/guide/admin/)」、5 は「[お客様ログイン用の設定](/guide/customer/)」で説明します。

## 料金

申し込みとプラグインは無料です。管理者ログインは月 5 人まで、お客様ログインは月 50 人まで無料で使えます。くわしくは[料金](/pricing/)をご覧ください。
