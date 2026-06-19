import express from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { probe, videoToGif } from './lib/ffmpeg.js';
import { checkFfmpeg, installHint } from './lib/ffmpeg-check.js';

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

// 生成済みGIFの id → パス を保持（プロセス内のみ）
const outputs = new Map();
// アップロード済み動画の id → パス
const sources = new Map();

/** POST /api/upload : 動画を受け取り解析して返す */
app.post('/api/upload', upload.single('video'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '動画ファイルがありません。' });
  }
  const id = path.basename(req.file.filename).replace(/^src-/, '').replace(/\.[^.]+$/, '');
  try {
    const meta = await probe(req.file.path);
    sources.set(id, req.file.path);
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

/** POST /api/convert : 2パスでGIFを生成 */
app.post('/api/convert', async (req, res) => {
  const { id, startSec, endSec, fps, width, dither, loop } = req.body || {};
  const inputPath = sources.get(id);
  if (!inputPath) {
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

  try {
    const { size } = await videoToGif({
      inputPath,
      palettePath,
      outputPath,
      startSec: start,
      endSec: end,
      fps: fpsNum,
      width: widthNum,
      dither: dither !== false,
      loop: loop !== false,
    });
    outputs.set(outId, outputPath);
    // 中間パレットは不要なので削除
    await rm(palettePath, { force: true });
    res.json({ outId, size });
  } catch (err) {
    await rm(palettePath, { force: true });
    await rm(outputPath, { force: true });
    res.status(500).json({ error: err.message });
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
