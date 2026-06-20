import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, readdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { probe, videoToGif, imagesToGif, normalizeFrames, buildSubtitleFilters } from './lib/ffmpeg.js';
import { checkFfmpeg, installHint } from './lib/ffmpeg-check.js';
import { resolveFont, fontHint } from './lib/font.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP_DIR = path.join(__dirname, 'tmp');
const PORT = process.env.PORT || 5174;

// アップロード上限（大きい動画も扱えるよう緩めに：2GB）
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024 * 1024;

await mkdir(TMP_DIR, { recursive: true });

// 起動時に古い一時ファイルを掃除（24時間より前のもの）
async function cleanupOldTmp() {
  try {
    const entries = await readdir(TMP_DIR);
    const now = Date.now();
    for (const name of entries) {
      const p = path.join(TMP_DIR, name);
      const s = await stat(p).catch(() => null);
      if (s && now - s.mtimeMs > 24 * 60 * 60 * 1000) {
        await rm(p, { recursive: true, force: true });
      }
    }
  } catch {
    /* 掃除失敗は致命的でないので無視 */
  }
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, TMP_DIR),
    filename: (req, file, cb) => {
      const id = randomUUID();
      const ext = path.extname(file.originalname) || '.mp4';
      cb(null, `src-${id}${ext}`);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_BYTES },
});

// 連番画像アップロード用（複数ファイル）。グループIDごとにサブディレクトリへ保存。
const uploadImages = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(TMP_DIR, `imgsrc-${req.groupId}`);
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      // 受信順（= 選択順）を保つため通し番号を付与。元の拡張子は維持。
      req._idx = (req._idx || 0) + 1;
      const ext = path.extname(file.originalname) || '.png';
      cb(null, `${String(req._idx).padStart(5, '0')}${ext}`);
    },
  }),
  limits: { fileSize: 64 * 1024 * 1024, files: 500 },
});

// 生成済みGIFの id → パス を保持（プロセス内のみ）
const outputs = new Map();
// アップロード済み動画の id → パス
const sources = new Map();
// アップロード済み連番画像の id → { paths: string[] }
const imageSources = new Map();

/** POST /api/upload : 動画を受け取り解析して返す */
app.post('/api/upload', upload.single('video'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '動画ファイルがありません。' });
  }
  const id = path.basename(req.file.filename).replace(/^src-/, '').replace(/\.[^.]+$/, '');
  try {
    const meta = await probe(req.file.path);
    sources.set(id, { path: req.file.path, width: meta.width, height: meta.height });
    res.json({
      id,
      duration: meta.duration,
      width: meta.width,
      height: meta.height,
    });
  } catch (err) {
    await rm(req.file.path, { force: true });
    res.status(400).json({ error: err.message });
  }
});

function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

/**
 * drawtext 用に色を正規化する。ffmpegが解釈できる形だけを通し、それ以外は null。
 * - #RGB → #RRGGBB に展開（ffmpegは3桁を受け付けないため）
 * - #RRGGBB / #RRGGBBAA はそのまま
 * - 色名（任意で @alpha）はそのまま（例: white, black@0.5）
 */
function sanitizeColor(c) {
  if (typeof c !== 'string') return null;
  const s = c.trim();
  const short = s.match(/^#([0-9a-fA-F]{3})$/);
  if (short) {
    const [r, g, b] = short[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) return s;
  if (/^0x[0-9a-fA-F]{6,8}$/.test(s)) return s;
  if (/^[A-Za-z]+(@[0-9.]+)?$/.test(s)) return s; // 色名（+任意のalpha）
  return null;
}

/** 出力GIFの高さ(px)を、指定横幅と元アスペクト比から求める。 */
function outputHeight(srcW, srcH, width) {
  if (!srcW || !srcH) return width || 0;
  const w = width && width > 0 ? width : srcW;
  return Math.round((w * srcH) / srcW);
}

/**
 * リクエストの subtitles から drawtext フィルタ列と後始末関数を作る。
 * フォント未検出時は statusCode 400 のエラーを投げる。
 * @returns {Promise<{extraFilters: string[], cleanup: () => Promise<void>}>}
 */
async function buildSubtitles(subtitles, outH, tagId) {
  const noop = { extraFilters: [], cleanup: async () => {} };
  if (!Array.isArray(subtitles) || subtitles.length === 0) return noop;

  // 先に有効な字幕（本文あり）だけ集める。1つも無ければフォント不要。
  const valid = subtitles.filter((s) => String(s.text ?? '').trim());
  if (valid.length === 0) return noop;

  const font = await resolveFont();
  if (!font) {
    const err = new Error(fontHint());
    err.statusCode = 400;
    throw err;
  }

  const textfiles = [];
  const specs = [];
  let i = 0;
  for (const s of valid) {
    const text = String(s.text).replace(/\r\n/g, '\n');
    const tf = path.join(TMP_DIR, `sub-${tagId}-${i}.txt`);
    await writeFile(tf, text, 'utf8');
    textfiles.push(tf);

    const sizeFrac = clamp(Number(s.sizeFrac) || 0.07, 0.01, 0.5);
    const fontSize = (outH || 100) * sizeFrac;
    specs.push({
      textfile: tf,
      fontSize,
      color: sanitizeColor(s.color) || 'white',
      xFrac: clamp(Number(s.xFrac ?? 0.5), 0, 1),
      yFrac: clamp(Number(s.yFrac ?? 0.9), 0, 1),
      outline: s.outline !== false,
      outlineColor: sanitizeColor(s.outlineColor) || 'black',
      borderW: Math.max(1, fontSize * 0.08),
      startSec: Number(s.startSec) || 0,
      endSec: Number(s.endSec) || 0,
    });
    i++;
  }

  const cleanup = async () => {
    for (const tf of textfiles) await rm(tf, { force: true });
  };
  return { extraFilters: buildSubtitleFilters(specs, font), cleanup };
}

/** POST /api/convert : 2パスでGIFを生成 */
app.post('/api/convert', async (req, res) => {
  const { id, startSec, endSec, fps, width, dither, loop, subtitles } = req.body || {};
  const src = sources.get(id);
  if (!src) {
    return res.status(404).json({ error: '元動画が見つかりません。アップロードし直してください。' });
  }

  // 入力バリデーション
  const fpsNum = Number(fps);
  if (!Number.isFinite(fpsNum) || fpsNum < 1 || fpsNum > 60) {
    return res.status(400).json({ error: 'fps は 1〜60 で指定してください。' });
  }
  const widthNum = Number(width) || 0;
  if (widthNum && (widthNum < 16 || widthNum > 4096)) {
    return res.status(400).json({ error: '横幅は 16〜4096px で指定してください。' });
  }
  const start = Number(startSec) || 0;
  const end = Number(endSec) || 0;
  if (end > 0 && end <= start) {
    return res.status(400).json({ error: '終了位置は開始位置より後にしてください。' });
  }

  const outId = randomUUID();
  const palettePath = path.join(TMP_DIR, `palette-${outId}.png`);
  const outputPath = path.join(TMP_DIR, `out-${outId}.gif`);

  let cleanupSubs = async () => {};
  try {
    const outH = outputHeight(src.width, src.height, widthNum);
    const subs = await buildSubtitles(subtitles, outH, outId);
    cleanupSubs = subs.cleanup;

    const { size } = await videoToGif({
      inputPath: src.path,
      palettePath,
      outputPath,
      startSec: start,
      endSec: end,
      fps: fpsNum,
      width: widthNum,
      dither: dither !== false,
      loop: loop !== false,
      extraFilters: subs.extraFilters,
    });
    outputs.set(outId, outputPath);
    // 中間パレットは不要なので削除
    await rm(palettePath, { force: true });
    res.json({ outId, size });
  } catch (err) {
    await rm(palettePath, { force: true });
    await rm(outputPath, { force: true });
    res.status(err.statusCode || 500).json({ error: err.message });
  } finally {
    await cleanupSubs();
  }
});

/** グループ用ディレクトリを用意してから画像アップロードを受ける */
async function prepareImageGroup(req, res, next) {
  req.groupId = randomUUID();
  try {
    await mkdir(path.join(TMP_DIR, `imgsrc-${req.groupId}`), { recursive: true });
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

/** POST /api/upload-images : 連番画像を受け取り、1枚目を解析して返す */
app.post('/api/upload-images', prepareImageGroup, uploadImages.array('images', 500), async (req, res) => {
  if (!req.files || req.files.length === 0) {
    return res.status(400).json({ error: '画像ファイルがありません。' });
  }
  // ファイル名で昇順ソート（通し番号プレフィックスにより受信順 = 選択順を維持）
  const paths = req.files
    .map((f) => f.path)
    .sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true }));

  try {
    const meta = await probe(paths[0]); // 画像でも width/height は取れる
    imageSources.set(req.groupId, { paths, width: meta.width, height: meta.height });
    res.json({ id: req.groupId, count: paths.length, width: meta.width, height: meta.height });
  } catch (err) {
    await rm(path.join(TMP_DIR, `imgsrc-${req.groupId}`), { recursive: true, force: true });
    res.status(400).json({ error: err.message });
  }
});

/** POST /api/convert-images : 連番画像を2パスでGIF化 */
app.post('/api/convert-images', async (req, res) => {
  const { id, fps, width, dither, loop, subtitles } = req.body || {};
  const group = imageSources.get(id);
  if (!group) {
    return res.status(404).json({ error: '画像が見つかりません。アップロードし直してください。' });
  }

  const fpsNum = Number(fps);
  if (!Number.isFinite(fpsNum) || fpsNum < 1 || fpsNum > 60) {
    return res.status(400).json({ error: 'fps は 1〜60 で指定してください。' });
  }
  const widthNum = Number(width) || 0;
  if (widthNum && (widthNum < 16 || widthNum > 4096)) {
    return res.status(400).json({ error: '横幅は 16〜4096px で指定してください。' });
  }

  const outId = randomUUID();
  const framesDir = path.join(TMP_DIR, `frames-${outId}`);
  const palettePath = path.join(TMP_DIR, `palette-${outId}.png`);
  const outputPath = path.join(TMP_DIR, `out-${outId}.gif`);

  let cleanupSubs = async () => {};
  try {
    const outH = outputHeight(group.width, group.height, widthNum);
    const subs = await buildSubtitles(subtitles, outH, outId);
    cleanupSubs = subs.cleanup;

    // 全フレームを1枚目の解像度に揃える（バラバラだとGIF化で落ちるため）
    const { pattern } = await normalizeFrames(group.paths, framesDir, {
      width: group.width,
      height: group.height,
    });
    const { size } = await imagesToGif({
      pattern,
      palettePath,
      outputPath,
      fps: fpsNum,
      width: widthNum,
      dither: dither !== false,
      loop: loop !== false,
      extraFilters: subs.extraFilters,
    });
    outputs.set(outId, outputPath);
    await rm(framesDir, { recursive: true, force: true });
    await rm(palettePath, { force: true });
    res.json({ outId, size });
  } catch (err) {
    await rm(framesDir, { recursive: true, force: true });
    await rm(palettePath, { force: true });
    await rm(outputPath, { force: true });
    res.status(err.statusCode || 500).json({ error: err.message });
  } finally {
    await cleanupSubs();
  }
});

/** GET /api/output/:outId : 生成GIFを配信 */
app.get('/api/output/:outId', (req, res) => {
  const p = outputs.get(req.params.outId);
  if (!p) return res.status(404).send('not found');
  const download = req.query.download === '1';
  res.type('gif');
  if (download) {
    res.setHeader('Content-Disposition', 'attachment; filename="output.gif"');
  }
  res.sendFile(p);
});

async function main() {
  const { ffmpeg, ffprobe } = await checkFfmpeg();
  if (!ffmpeg || !ffprobe) {
    console.error('\n' + installHint() + '\n');
    process.exit(1);
  }
  await cleanupOldTmp();
  app.listen(PORT, () => {
    console.log(`\n  GIF作成ツールが起動しました → http://localhost:${PORT}\n`);
  });
}

main();
