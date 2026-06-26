# 🎞️ GIF作成ツール（ブラウザ完結版）

動画・連番画像から高画質・低容量のGIFを作る個人用ツールです。
**変換はすべてあなたのブラウザの中で実行**され、ファイルがサーバーへ送信されることはありません。
サーバーや ffmpeg のインストールは不要で、GitHub Pages にそのまま置けます。

👉 公開URL: **https://nirayuki-slides.github.io/GIF-create/**

画質とサイズの両立は、ffmpeg の2パス処理（`palettegen` → `paletteuse`）で実現しています。
GIFは256色のパレット形式なので、入力に最適化したパレットを生成して使うことで、
くっきりした見た目とファイルサイズの削減を両立します。

## 仕組み（重要）

- 変換エンジンに **[ffmpeg.wasm](https://ffmpegwasm.netlify.app/)（`@ffmpeg/ffmpeg` v0.12 系）** を採用し、WebAssembly でブラウザ内変換します。
- **シングルスレッド版 core（`@ffmpeg/core` の ESM ビルド）** を使用しています（= 技術選定の方式B）。
  - マルチスレッド版（`core-mt`）は `SharedArrayBuffer` が必要で、それには cross-origin isolation（COOP/COEP ヘッダ）が要ります。GitHub Pages はこのヘッダを送れないため、**ヘッダ不要で確実に動くシングルスレッド版**を選びました。
  - トレードオフとして変換はネイティブ ffmpeg より低速です（特に長い動画・高fps・大きい解像度）。短いクリップ向けです。
- core / wasm（約32MB）は CDN（unpkg）から初回に読み込み、Blob URL 経由でロードします。**初回変換時に少し時間がかかります**（以降はキャッシュ）。

### 字幕について

ネイティブ版は ffmpeg の `drawtext`＋システムフォントで字幕を焼いていましたが、
ブラウザ版（wasm core）はフォントを同梱せずに済むよう方式を変更しています。

- 字幕は **ブラウザの Canvas で出力解像度ぴったりの透過PNGに描画**し、それを ffmpeg の `overlay` フィルタで各表示時間（`enable=between(t,…)`）に重ねて焼き込みます。
- 文字は**ブラウザの標準フォントでそのまま描画**されるため、日本語フォントの用意は不要で、プレビューと出力がほぼ一致（WYSIWYG）します。

## できること

**動画 → GIF**
- トリミング（開始・終了をスライダー、または再生位置からIN/OUT指定）
- 出力設定：fps / 横幅 / ディザ（階調の滑らかさ）/ ループ

**連番画像 → GIF**
- 複数画像をまとめて選択（ファイル名の自然順 = フレーム順）
- png / jpg / webp などの混在もOK（ブラウザ内でPNGに正規化）
- 解像度が違う画像が混ざってもOK（1枚目の寸法に自動で統一。アスペクト比が違う画像は黒帯で中央寄せ）
- fps（1秒あたりの枚数）/ 横幅 / ディザ / ループ

**字幕（テキスト焼き込み・動画/連番画像 両対応）**
- 複数の字幕を追加可能（テロップ）
- プレビュー上でドラッグして位置決め（上/中央/下のプリセットも）
- フォントサイズ / 文字色 / 縁取り（色つき）/ 表示開始・終了秒を個別設定

共通：生成後にファイルサイズと寸法を表示、その場でプレビュー・ダウンロード。

## 対応ブラウザ

WebAssembly と Web Worker を使うため、**最新版の Chrome / Edge / Firefox / Safari** を推奨します。
スマホでも動きますが、メモリと速度の都合で長い動画には向きません。
※ シングルスレッド版のため `SharedArrayBuffer`／COOP・COEP は不要です。

## 使い方

公開URL（上記）を開き、上部タブで「動画から」「連番画像から」を切り替えるだけです。

- **動画から**：動画をドラッグ&ドロップ → トリミング範囲・fps・横幅を調整 →（必要なら字幕追加）→「GIFに変換」
- **連番画像から**：画像を複数選択（選択順がフレーム順）→ fps・横幅を調整 →（必要なら字幕追加）→「GIFに変換」

変換後はプレビューを確認してダウンロードできます。

### サイズを小さくしたいとき

- **横幅を小さく**する（例：480 → 320）
- **ディザをOFF**にする（階調はやや粗くなるがサイズ減）
- **fpsを下げる**（例：15 → 10）

## 開発・ビルド

```bash
npm install      # 依存をインストール
npm run dev      # 開発サーバー（Vite）
npm run build    # dist/ に静的サイトを出力
npm run preview  # ビルド結果をローカル確認
```

Vite を使用し、GitHub Pages のサブパス（`/GIF-create/`）で動くよう `base: './'`（相対パス出力）を設定しています。

### デプロイ

`.github/workflows/deploy.yml` により、**`main` ブランチへの push で GitHub Pages に自動デプロイ**されます
（`npm ci` → `npm run build` → `dist/` を Pages artifact として公開）。

初回のみリポジトリ側で次の設定が必要です。

1. リポジトリを **public** にする（Pages を無料で使う場合）
2. **Settings → Pages → Build and deployment → Source** を **「GitHub Actions」** に設定

## 構成

```
index.html               アプリのエントリ（Vite）
src/main.js              UI + ffmpeg.wasm による変換ロジック（全機能）
src/style.css            スタイル
vite.config.js           Vite 設定（base: './', publicDir 無効）
.github/workflows/       GitHub Pages 自動デプロイ
dist/                    ビルド成果物（gitignore）

# 旧ローカル版（ネイティブ ffmpeg を使うサーバー版・参考として残置）
server.js / lib/ / public/   ※ホスト版（静的サイト）では使いません
```

> 旧版（`npm run start:legacy`）はローカルにネイティブ ffmpeg が必要なサーバー実装で、
> 互換のために残してあります。GitHub Pages 上では `src/` のブラウザ完結版のみが動作します。
