# 🎞️ GIF作成ツール

動画から高画質・低容量のGIFを作る、**ローカル完結**の個人用ツールです。
ブラウザのGUIで操作し、裏ではネイティブの **ffmpeg** が処理します（外部送信なし）。

画質とサイズの両立は、ffmpegの2パス処理（`palettegen` → `paletteuse`）で実現しています。
GIFは256色のパレット形式なので、入力動画に最適化したパレットを生成して使うことで、
くっきりした見た目とファイルサイズの削減を両立します。

## できること

**動画 → GIF**（フェーズ1）
- トリミング（開始・終了をスライダー、または再生位置からIN/OUT指定）
- 出力設定：fps / 横幅 / ディザ（階調の滑らかさ）/ ループ

**連番画像 → GIF**（フェーズ2）
- 複数画像をまとめて選択（選択順 = フレーム順）
- png / jpg / webp などの混在もOK（内部でPNGに正規化）
- fps（1秒あたりの枚数）/ 横幅 / ディザ / ループ
- 解像度が違う画像が混ざってもOK（1枚目の寸法に自動で統一。アスペクト比が違う画像は黒帯で中央寄せ）

**字幕（テキスト焼き込み）**（フェーズ3／動画・連番画像 両対応）
- 複数の字幕を追加可能（テロップ）
- プレビュー上でドラッグして位置決め（上/中央/下のプリセットも）
- フォントサイズ / 文字色 / 縁取り（色つき）/ 表示開始・終了秒を個別設定
- 日本語フォントは自動検出（後述）。`drawtext` で高品質に焼き込み

共通：生成後にファイルサイズと寸法を表示、その場でプレビュー・ダウンロード

## 必要なもの

- **Node.js 18 以上**（推奨 v20+）
- **ffmpeg / ffprobe**（PATHが通っていること）

### ffmpeg のインストール

| OS | コマンド |
| --- | --- |
| macOS (Homebrew) | `brew install ffmpeg` |
| Windows (winget) | `winget install Gyan.FFmpeg` |
| Windows (Chocolatey) | `choco install ffmpeg` |
| Ubuntu / Debian | `sudo apt install ffmpeg` |

インストール後、ターミナルで `ffmpeg -version` が表示されればOKです。

### 字幕用フォント（任意）

字幕機能を使うときだけ、日本語が出せるフォントが必要です。次の順で自動検出します。

1. 環境変数 `GIF_FONT`（フォントファイルの絶対パス）
2. `fc-match`（fontconfig。macOS/Linux）
3. OS標準のフォント（Windowsのメイリオ/游ゴシック、macOSのヒラギノ、LinuxのNoto/IPA など）

見つからない場合は、字幕変換時に案内が出ます。明示指定する例：

```bash
# macOS の例
GIF_FONT="/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc" npm start
# Linux で未導入なら
sudo apt install fonts-noto-cjk
```

字幕を使わない変換はフォントが無くても動作します。

## 使い方

### Windows（ダブルクリックで起動）

エクスプローラーから次のbatをダブルクリックするだけで使えます。

1. 初回だけ **`初回セットアップ.bat`**（依存のインストール）
2. 次回以降は **`起動.bat`**（サーバ起動＋ブラウザ自動オープン）

※ 別途 [Node.js](https://nodejs.org/) と [ffmpeg](https://www.gyan.dev/ffmpeg/builds/)（`winget install Gyan.FFmpeg`）が必要です。

### macOS / Linux（ターミナル）

```bash
# 初回のみ
npm install

# 起動（ブラウザが自動で開きます）
./start.sh
#   または
npm start
```

ブラウザで `http://localhost:5174` が開きます。
ポートを変えたい場合は `PORT=8080 npm start` のように指定してください。

上部のタブで「動画から」「連番画像から」を切り替えます。

- **動画から**：動画をドラッグ&ドロップ → トリミング範囲・fps・横幅を調整 → 「GIFに変換」
- **連番画像から**：画像を複数選択（選択順がフレーム順）→ fps・横幅を調整 → 「GIFに変換」

変換後はプレビューを確認してダウンロードできます。

### サイズを小さくしたいとき

- **横幅を小さく**する（例：480 → 320）
- **ディザをOFF**にする（階調はやや粗くなるがサイズ減）
- **fpsを下げる**（例：15 → 10）

## 構成

```
server.js            Expressサーバ（静的配信 + API）
lib/ffmpeg.js        変換コア ※全フェーズ共通
                       twoPassGif()         : palettegen→paletteuse の2パス処理
                       videoToGif()         : 動画入力
                       imagesToGif()        : 連番画像入力
                       normalizeFrames()    : 画像を連番PNGに正規化
                       buildSubtitleFilters(): 字幕 drawtext フィルタ生成
lib/ffmpeg-check.js  ffmpeg/ffprobe の存在チェック
lib/font.js          字幕用フォントの自動検出
public/              GUI（index.html / app.js / style.css）
tmp/                 一時ファイル（自動生成・gitignore）
start.sh             起動 + ブラウザ自動オープン
```

一時ファイルは `tmp/` に作られ、起動時に24時間より古いものを自動削除します。
