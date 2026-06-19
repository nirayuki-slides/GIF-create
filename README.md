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
- ※ GIFは全フレーム同寸法のため、画像のサイズは揃えてください

共通：生成後にファイルサイズと寸法を表示、その場でプレビュー・ダウンロード

> 今後の予定：字幕の焼き込み（フェーズ3）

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

## 使い方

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
                       twoPassGif()    : palettegen→paletteuse の2パス処理
                       videoToGif()    : 動画入力
                       imagesToGif()   : 連番画像入力
                       normalizeFrames(): 画像を連番PNGに正規化
lib/ffmpeg-check.js  ffmpeg/ffprobe の存在チェック
public/              GUI（index.html / app.js / style.css）
tmp/                 一時ファイル（自動生成・gitignore）
start.sh             起動 + ブラウザ自動オープン
```

一時ファイルは `tmp/` に作られ、起動時に24時間より古いものを自動削除します。
