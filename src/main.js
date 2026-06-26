'use strict';

import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';

const $ = (id) => document.getElementById(id);

/* =========================================================
 * ffmpeg.wasm エンジン（シングルスレッド core = 方式B）
 *   GitHub Pages は COOP/COEP を送れず SharedArrayBuffer が使えないため、
 *   SharedArrayBuffer 不要のシングルスレッド core を採用（確実だが低速）。
 *   core/wasm は unpkg(CDN) から取得し toBlobURL で読み込む。
 * ========================================================= */
// ffmpeg.wasm のワーカーは module 型で生成されるため、core は importScripts では
// なく動的 import で読む。よって UMD ではなく ESM ビルド（export default あり）を使う。
const CORE_VERSION = '0.12.10';
const CORE_BASE = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm`;

const engineStatus = $('engineStatus');
const progressText = $('progressText');

let ffmpeg = null;
let loadPromise = null;

function setEngineStatus(msg) {
  engineStatus.textContent = msg || '';
}

async function getFfmpeg() {
  if (ffmpeg && ffmpeg.loaded) return ffmpeg;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    setEngineStatus('変換エンジン（ffmpeg.wasm）を初回読み込み中… 30MB程度');
    const inst = new FFmpeg();
    inst.on('progress', ({ progress }) => {
      if (Number.isFinite(progress) && progress >= 0 && progress <= 1) {
        progressText.textContent = `${Math.round(progress * 100)}%`;
      }
    });
    const [coreURL, wasmURL] = await Promise.all([
      toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    ]);
    await inst.load({ coreURL, wasmURL });
    ffmpeg = inst;
    setEngineStatus('変換エンジンの準備ができました。');
    return inst;
  })();

  try {
    return await loadPromise;
  } catch (err) {
    loadPromise = null;
    setEngineStatus('変換エンジンの読み込みに失敗しました。通信環境を確認して再読み込みしてください。');
    throw err;
  }
}

/* =========================================================
 * 共通: 結果/エラー表示
 * ========================================================= */
const resultSection = $('result');
const progress = $('progress');
const resultBody = $('resultBody');
const resultImg = $('resultImg');
const resultMeta = $('resultMeta');
const downloadBtn = $('downloadBtn');
const errorBox = $('error');

let lastResultUrl = null;

function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
function fmtTime(s) {
  return Number(s).toFixed(2);
}

function showProgress() {
  resultSection.classList.remove('hidden');
  resultBody.classList.add('hidden');
  errorBox.classList.add('hidden');
  progress.classList.remove('hidden');
  progressText.textContent = '';
  resultSection.scrollIntoView({ behavior: 'smooth' });
}

function showResult(blob, metaText) {
  if (lastResultUrl) URL.revokeObjectURL(lastResultUrl);
  lastResultUrl = URL.createObjectURL(blob);
  resultImg.src = lastResultUrl;
  downloadBtn.href = lastResultUrl;
  resultMeta.textContent = `ファイルサイズ ${fmtSize(blob.size)}${metaText ? ' ／ ' + metaText : ''}`;
  progress.classList.add('hidden');
  resultBody.classList.remove('hidden');
}

function showError(msg) {
  if (!msg) {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
    return;
  }
  resultSection.classList.remove('hidden');
  progress.classList.add('hidden');
  resultBody.classList.add('hidden');
  errorBox.classList.remove('hidden');
  errorBox.textContent = msg;
  resultSection.scrollIntoView({ behavior: 'smooth' });
}

/* =========================================================
 * タブ切り替え
 * ========================================================= */
const videoMode = $('videoMode');
const imagesMode = $('imagesMode');
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const mode = tab.dataset.mode;
    videoMode.classList.toggle('hidden', mode !== 'video');
    imagesMode.classList.toggle('hidden', mode !== 'images');
    resultSection.classList.add('hidden');
  });
});

/* =========================================================
 * 変換ヘルパ（ffmpeg.wasm 上で 1パスのパレット2段（split）GIF生成）
 * ========================================================= */
const clamp01 = (n) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

function extOf(name, fallback) {
  const m = /\.[^.\\/]+$/.exec(name || '');
  return m ? m[0].toLowerCase() : fallback;
}

/** 出力GIFの高さ(px)を、指定横幅と元アスペクト比から求める。 */
function outputHeight(srcW, srcH, width) {
  if (!srcW || !srcH) return width || 0;
  const w = width && width > 0 ? width : srcW;
  return Math.round((w * srcH) / srcW);
}

/**
 * 字幕1件を「出力解像度ぴったりの透過PNG」に描画する。
 * drawtext の代わりに Canvas で焼くことで、ffmpeg側にフォントを用意せずに
 * 日本語もブラウザの標準フォントでそのまま描ける（プレビューとWYSIWYG）。
 * overlay=0:0 で重ねるため、座標は出力フレーム内に直接配置する。
 */
function renderSubtitlePng(sub, outW, outH) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');

    const fontPx = Math.max(1, outH * (Number(sub.sizeFrac) || 0.08));
    ctx.font = `700 ${fontPx}px system-ui, "Hiragino Sans", "Noto Sans JP", "Yu Gothic", "Meiryo", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    const lines = String(sub.text ?? '').replace(/\r\n/g, '\n').split('\n');
    const lineH = fontPx * 1.15;
    const cx = clamp01(sub.xFrac ?? 0.5) * outW;
    const cy = clamp01(sub.yFrac ?? 0.9) * outH;
    let y = cy - (lineH * (lines.length - 1)) / 2;

    const outline = sub.outline !== false;
    const outlineColor = sub.outlineColor || '#000000';
    const color = sub.color || '#ffffff';
    const borderW = Math.max(1, fontPx * 0.08);

    for (const line of lines) {
      if (outline) {
        ctx.lineWidth = borderW * 2; // strokeは中心線基準なので drawtext の borderw 相当に倍化
        ctx.strokeStyle = outlineColor;
        ctx.strokeText(line, cx, y);
      }
      ctx.fillStyle = color;
      ctx.fillText(line, cx, y);
      y += lineH;
    }

    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('字幕の描画に失敗しました。'));
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))).catch(reject);
    }, 'image/png');
  });
}

/** 有効な字幕（本文あり）だけ取り出す。 */
function validSubs(subtitles) {
  if (!Array.isArray(subtitles)) return [];
  return subtitles.filter((s) => String(s.text ?? '').trim());
}

/**
 * filter_complex を組み立てる。
 *  - base: fps + scale（lanczos）
 *  - 字幕がある場合は overlay を enable(timeline) 付きで重ねる
 *  - split で palettegen(stats_mode=diff) → paletteuse(dither) の2段
 * 末尾ノードは無名にして自動マップさせる。
 */
function buildFilterComplex({ fps, scaleFilter, dither, subs }) {
  let chain = `[0:v]fps=${fps}`;
  if (scaleFilter) chain += `,${scaleFilter}`;
  const ditherSpec = dither ? 'bayer:bayer_scale=3' : 'none';
  const tail = `split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=${ditherSpec}`;

  if (subs.length === 0) {
    return `${chain},${tail}`;
  }

  let g = `${chain}[base]`;
  let prev = 'base';
  subs.forEach((s, i) => {
    const inIdx = i + 1; // [0]=本編, [1..]=字幕PNG
    const a = Number(s.startSec) || 0;
    const b = Number(s.endSec) > 0 ? Number(s.endSec) : 1e9;
    const lbl = `s${i}`;
    // 値内のカンマ衝突を避けるため enable をシングルクォートで囲む（ffmpegパーサが解釈）
    g += `;[${prev}][${inIdx}:v]overlay=0:0:enable='between(t,${a},${b})'[${lbl}]`;
    prev = lbl;
  });
  g += `;[${prev}]${tail}`;
  return g;
}

/** scale フィルタ文字列を返す。字幕ありなら出力サイズぴったりに合わせる。 */
function scaleFilterFor(width, outW, outH, hasSubs) {
  if (width && width > 0) {
    return hasSubs
      ? `scale=${outW}:${outH}:flags=lanczos`
      : `scale=${width}:-1:flags=lanczos`;
  }
  return ''; // 元サイズ維持
}

/** ffmpeg 実行 → output.gif を Blob で返す。一時ファイルは毎回掃除。 */
async function runGif(ff, { inputArgs, subPngs, filterComplex, loop }) {
  const written = ['output.gif'];
  try {
    for (let i = 0; i < subPngs.length; i++) {
      const name = `sub${i}.png`;
      await ff.writeFile(name, subPngs[i]);
      written.push(name);
    }
    const args = [
      ...inputArgs.cli,
      ...subPngs.flatMap((_, i) => ['-i', `sub${i}.png`]),
      '-filter_complex', filterComplex,
      '-loop', loop ? '0' : '-1',
      'output.gif',
    ];
    await ff.exec(args);
    const data = await ff.readFile('output.gif');
    return new Blob([data.buffer], { type: 'image/gif' });
  } finally {
    for (const f of written.concat(inputArgs.files)) {
      try { await ff.deleteFile(f); } catch { /* 無視 */ }
    }
  }
}

/* =========================================================
 * 動画モード
 * ========================================================= */
const vstate = { file: null, duration: 0, srcWidth: 0, srcHeight: 0 };

const dropzone = $('dropzone');
const fileInput = $('fileInput');
const editor = $('editor');
const video = $('video');
const meta = $('meta');
const startRange = $('startRange');
const endRange = $('endRange');
const startLabel = $('startLabel');
const endLabel = $('endLabel');

const videoSubs = createSubtitleEditor({
  overlay: $('videoOverlay'),
  listEl: $('videoSubList'),
  addBtn: $('videoSubAdd'),
  getDuration: () => Math.max(0, Number(endRange.value) - Number(startRange.value)),
});
video.addEventListener('loadedmetadata', () => videoSubs.refresh());

$('pickBtn').addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', (e) => {
  if (e.target === dropzone || e.target.classList.contains('dropzone-inner')) fileInput.click();
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) loadVideo(fileInput.files[0]);
});
setupDnd(dropzone, (files) => {
  if (files[0]) loadVideo(files[0]);
});

function loadVideo(file) {
  showError('');
  if (!file.type.startsWith('video/')) {
    showError('動画ファイルを選択してください。');
    return;
  }
  if (video.src) URL.revokeObjectURL(video.src);
  const url = URL.createObjectURL(file);
  const onMeta = () => {
    video.removeEventListener('error', onErr);
    vstate.file = file;
    vstate.duration = Number.isFinite(video.duration) ? video.duration : 0;
    vstate.srcWidth = video.videoWidth;
    vstate.srcHeight = video.videoHeight;
    setupTrim(vstate.duration);
    meta.textContent = `長さ ${fmtTime(vstate.duration)}s ／ ${vstate.srcWidth}×${vstate.srcHeight}px`;
    dropzone.classList.add('hidden');
    editor.classList.remove('hidden');
    resultSection.classList.add('hidden');
  };
  const onErr = () => {
    video.removeEventListener('loadedmetadata', onMeta);
    showError('この動画は読み込めませんでした。別の形式（mp4など）をお試しください。');
  };
  video.addEventListener('loadedmetadata', onMeta, { once: true });
  video.addEventListener('error', onErr, { once: true });
  video.src = url;
}

function setupTrim(duration) {
  for (const r of [startRange, endRange]) {
    r.min = 0;
    r.max = duration;
    r.step = Math.max(0.01, duration / 1000);
  }
  startRange.value = 0;
  endRange.value = duration;
  startLabel.textContent = fmtTime(0);
  endLabel.textContent = fmtTime(duration);
}

startRange.addEventListener('input', () => {
  let s = Number(startRange.value);
  if (s >= Number(endRange.value)) {
    s = Math.max(0, Number(endRange.value) - Number(startRange.step));
    startRange.value = s;
  }
  startLabel.textContent = fmtTime(s);
  video.currentTime = s;
});
endRange.addEventListener('input', () => {
  let en = Number(endRange.value);
  if (en <= Number(startRange.value)) {
    en = Math.min(vstate.duration, Number(startRange.value) + Number(endRange.step));
    endRange.value = en;
  }
  endLabel.textContent = fmtTime(en);
  video.currentTime = en;
});
$('setStart').addEventListener('click', () => {
  startRange.value = video.currentTime;
  startRange.dispatchEvent(new Event('input'));
});
$('setEnd').addEventListener('click', () => {
  endRange.value = video.currentTime;
  endRange.dispatchEvent(new Event('input'));
});

$('convertBtn').addEventListener('click', async () => {
  if (!vstate.file) return;
  const convertBtn = $('convertBtn');
  convertBtn.disabled = true;
  showProgress();
  try {
    const fps = Number($('fps').value);
    const width = Number($('width').value) || 0;
    const dither = $('dither').checked;
    const loop = $('loop').checked;
    const startSec = Number(startRange.value) || 0;
    const endSec = Number(endRange.value) || 0;
    if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error('fps は 1〜60 で指定してください。');
    if (width && (width < 16 || width > 4096)) throw new Error('横幅は 16〜4096px で指定してください。');
    if (endSec > 0 && endSec <= startSec) throw new Error('終了位置は開始位置より後にしてください。');

    const subs = validSubs(videoSubs.getData());
    const outW = width > 0 ? width : vstate.srcWidth;
    const outH = outputHeight(vstate.srcWidth, vstate.srcHeight, width);

    const ff = await getFfmpeg();
    const inName = 'input' + extOf(vstate.file.name, '.mp4');
    await ff.writeFile(inName, await fetchFile(vstate.file));

    const subPngs = [];
    for (const s of subs) subPngs.push(await renderSubtitlePng(s, outW, outH));

    const cli = [];
    if (startSec > 0) cli.push('-ss', String(startSec));
    if (endSec > 0) cli.push('-to', String(endSec));
    cli.push('-i', inName);

    const filterComplex = buildFilterComplex({
      fps,
      scaleFilter: scaleFilterFor(width, outW, outH, subs.length > 0),
      dither,
      subs,
    });

    const blob = await runGif(ff, {
      inputArgs: { cli, files: [inName] },
      subPngs,
      filterComplex,
      loop,
    });

    showResult(blob, `幅 ${outW}px ／ ${fps}fps`);
  } catch (err) {
    showError(errMessage(err));
  } finally {
    convertBtn.disabled = false;
  }
});

$('resetBtn').addEventListener('click', () => {
  vstate.file = null;
  fileInput.value = '';
  if (video.src) URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
  videoSubs.reset();
  editor.classList.add('hidden');
  resultSection.classList.add('hidden');
  dropzone.classList.remove('hidden');
  showError('');
});

/* =========================================================
 * 連番画像モード
 * ========================================================= */
const istate = { files: [], count: 0, srcWidth: 0, srcHeight: 0, urls: [], mainUrl: null };

const imgDropzone = $('imgDropzone');
const imgFileInput = $('imgFileInput');
const imgEditor = $('imgEditor');
const thumbs = $('thumbs');
const imgMeta = $('imgMeta');
const imgPreviewMain = $('imgPreviewMain');

const imgSubs = createSubtitleEditor({
  overlay: $('imgOverlay'),
  listEl: $('imgSubList'),
  addBtn: $('imgSubAdd'),
  getDuration: () => istate.count / (Number($('imgFps').value) || 1),
});
imgPreviewMain.addEventListener('load', () => imgSubs.refresh());

$('imgPickBtn').addEventListener('click', () => imgFileInput.click());
imgDropzone.addEventListener('click', (e) => {
  if (e.target === imgDropzone || e.target.classList.contains('dropzone-inner')) imgFileInput.click();
});
imgFileInput.addEventListener('change', () => {
  if (imgFileInput.files.length) loadImages(imgFileInput.files);
});
setupDnd(imgDropzone, (files) => {
  const imgs = files.filter((f) => f.type.startsWith('image/'));
  if (imgs.length) loadImages(imgs);
});

function loadImages(fileList) {
  showError('');
  // 選択順 = フレーム順。ファイル名で自然順ソートして安定化。
  const files = Array.from(fileList)
    .filter((f) => f.type.startsWith('image/'))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (files.length === 0) {
    showError('画像ファイルを選択してください。');
    return;
  }
  const probe = new Image();
  const url = URL.createObjectURL(files[0]);
  probe.onload = () => {
    clearThumbUrls();
    istate.files = files;
    istate.count = files.length;
    istate.srcWidth = probe.naturalWidth;
    istate.srcHeight = probe.naturalHeight;
    renderThumbs(files);
    if (istate.mainUrl) URL.revokeObjectURL(istate.mainUrl);
    istate.mainUrl = url;
    imgPreviewMain.src = url;
    imgMeta.textContent = `${files.length}枚 ／ 1枚目 ${probe.naturalWidth}×${probe.naturalHeight}px`;
    imgDropzone.classList.add('hidden');
    imgEditor.classList.remove('hidden');
    resultSection.classList.add('hidden');
  };
  probe.onerror = () => {
    URL.revokeObjectURL(url);
    showError('画像を読み込めませんでした。');
  };
  probe.src = url;
}

function renderThumbs(files) {
  thumbs.innerHTML = '';
  const MAX = 24;
  files.slice(0, MAX).forEach((f) => {
    const url = URL.createObjectURL(f);
    istate.urls.push(url);
    const img = document.createElement('img');
    img.src = url;
    thumbs.appendChild(img);
  });
  if (files.length > MAX) {
    const more = document.createElement('div');
    more.className = 'more';
    more.textContent = `+${files.length - MAX}枚`;
    thumbs.appendChild(more);
  }
}

function clearThumbUrls() {
  istate.urls.forEach((u) => URL.revokeObjectURL(u));
  istate.urls = [];
}

/**
 * 各画像を「1枚目の寸法」に正規化した PNG(Uint8Array) 列にする。
 * アスペクト比を保って縮小し、余白は中央に黒パディング（GIFは全フレーム同寸法が必須）。
 */
function normalizeImage(file, tw, th) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, tw, th);
      const scale = Math.min(tw / img.naturalWidth, th / img.naturalHeight);
      const dw = Math.round(img.naturalWidth * scale);
      const dh = Math.round(img.naturalHeight * scale);
      ctx.drawImage(img, Math.round((tw - dw) / 2), Math.round((th - dh) / 2), dw, dh);
      canvas.toBlob((blob) => {
        if (!blob) return reject(new Error(`画像の変換に失敗しました（${file.name}）。`));
        blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf))).catch(reject);
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`画像の読み込みに失敗しました（${file.name}）。`));
    };
    img.src = url;
  });
}

$('imgConvertBtn').addEventListener('click', async () => {
  if (!istate.files.length) return;
  const btn = $('imgConvertBtn');
  btn.disabled = true;
  showProgress();
  try {
    const fps = Number($('imgFps').value);
    const width = Number($('imgWidth').value) || 0;
    const dither = $('imgDither').checked;
    const loop = $('imgLoop').checked;
    if (!Number.isFinite(fps) || fps < 1 || fps > 60) throw new Error('fps は 1〜60 で指定してください。');
    if (width && (width < 16 || width > 4096)) throw new Error('横幅は 16〜4096px で指定してください。');

    const subs = validSubs(imgSubs.getData());
    const outW = width > 0 ? width : istate.srcWidth;
    const outH = outputHeight(istate.srcWidth, istate.srcHeight, width);

    const ff = await getFfmpeg();

    // フレームを 1枚目寸法に正規化して f%05d.png として書き込む
    const frameNames = [];
    for (let i = 0; i < istate.files.length; i++) {
      const png = await normalizeImage(istate.files[i], istate.srcWidth, istate.srcHeight);
      const name = `f${String(i + 1).padStart(5, '0')}.png`;
      await ff.writeFile(name, png);
      frameNames.push(name);
    }

    const subPngs = [];
    for (const s of subs) subPngs.push(await renderSubtitlePng(s, outW, outH));

    const cli = ['-framerate', String(fps), '-i', 'f%05d.png'];
    const filterComplex = buildFilterComplex({
      fps,
      scaleFilter: scaleFilterFor(width, outW, outH, subs.length > 0),
      dither,
      subs,
    });

    const blob = await runGif(ff, {
      inputArgs: { cli, files: frameNames },
      subPngs,
      filterComplex,
      loop,
    });

    showResult(blob, `${istate.count}枚 ／ 幅 ${outW}px ／ ${fps}fps`);
  } catch (err) {
    showError(errMessage(err));
  } finally {
    btn.disabled = false;
  }
});

$('imgResetBtn').addEventListener('click', () => {
  istate.files = [];
  istate.count = 0;
  imgFileInput.value = '';
  clearThumbUrls();
  if (istate.mainUrl) { URL.revokeObjectURL(istate.mainUrl); istate.mainUrl = null; }
  imgPreviewMain.removeAttribute('src');
  thumbs.innerHTML = '';
  imgSubs.reset();
  imgEditor.classList.add('hidden');
  resultSection.classList.add('hidden');
  imgDropzone.classList.remove('hidden');
  showError('');
});

/* =========================================================
 * 共通ヘルパ
 * ========================================================= */
function errMessage(err) {
  const m = (err && err.message) || String(err);
  return `変換に失敗しました：${m}`;
}

function setupDnd(el, onFiles) {
  ['dragover', 'dragenter'].forEach((ev) =>
    el.addEventListener(ev, (e) => {
      e.preventDefault();
      el.classList.add('dragover');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    el.addEventListener(ev, (e) => {
      e.preventDefault();
      el.classList.remove('dragover');
    })
  );
  el.addEventListener('drop', (e) => {
    onFiles(Array.from(e.dataTransfer.files));
  });
}

/* =========================================================
 * 字幕エディタ（動画・連番画像で共有）
 *   - プレビュー上にドラッグ可能なテキストを重ねる
 *   - 位置/サイズは「割合」で保持しWYSIWYG（出力px換算は変換時）
 * ========================================================= */
function createSubtitleEditor({ overlay, listEl, addBtn, getDuration }) {
  const subs = [];

  function add() {
    const dur = getDuration() || 0;
    const s = {
      text: '字幕',
      xFrac: 0.5,
      yFrac: 0.88,
      sizeFrac: 0.08,
      color: '#ffffff',
      outline: true,
      outlineColor: '#000000',
      startSec: 0,
      endSec: Number(dur.toFixed(2)),
      el: null,
      row: null,
    };
    subs.push(s);
    createOverlayEl(s);
    createRow(s);
    renderOverlay(s);
    selectOnly(s);
  }

  function remove(s) {
    const i = subs.indexOf(s);
    if (i < 0) return;
    subs.splice(i, 1);
    if (s.el) s.el.remove();
    if (s.row) s.row.remove();
  }

  function selectOnly(s) {
    subs.forEach((o) => o.el && o.el.classList.toggle('selected', o === s));
  }

  function outlineShadow(color, w) {
    const o = [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        if (dx || dy) o.push(`${dx * w}px ${dy * w}px 0 ${color}`);
    return o.join(',');
  }

  function renderOverlay(s) {
    const el = s.el;
    if (!el) return;
    el.textContent = s.text || ' ';
    el.style.left = s.xFrac * 100 + '%';
    el.style.top = s.yFrac * 100 + '%';
    const h = overlay.getBoundingClientRect().height || 0;
    const fontPx = Math.max(6, h * s.sizeFrac);
    el.style.fontSize = fontPx + 'px';
    el.style.color = s.color;
    el.style.textShadow = s.outline ? outlineShadow(s.outlineColor, Math.max(1, fontPx * 0.06)) : 'none';
  }

  function createOverlayEl(s) {
    const el = document.createElement('div');
    el.className = 'sub-overlay';
    overlay.appendChild(el);
    s.el = el;
    makeDraggable(s);
  }

  function makeDraggable(s) {
    const el = s.el;
    const point = (e) => (e.touches ? e.touches[0] : e);
    const onMove = (e) => {
      const r = overlay.getBoundingClientRect();
      const p = point(e);
      s.xFrac = clamp01((p.clientX - r.left) / r.width);
      s.yFrac = clamp01((p.clientY - r.top) / r.height);
      renderOverlay(s);
      e.preventDefault();
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('touchmove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('touchend', onUp);
    };
    const onDown = (e) => {
      selectOnly(s);
      window.addEventListener('mousemove', onMove);
      window.addEventListener('touchmove', onMove, { passive: false });
      window.addEventListener('mouseup', onUp);
      window.addEventListener('touchend', onUp);
      e.preventDefault();
    };
    el.addEventListener('mousedown', onDown);
    el.addEventListener('touchstart', onDown, { passive: false });
  }

  function createRow(s) {
    const row = document.createElement('div');
    row.className = 'sub-item';
    row.innerHTML = `
      <textarea rows="1" placeholder="字幕テキスト"></textarea>
      <div class="sub-row">
        <label>色 <input type="color" data-k="color" /></label>
        <label><input type="checkbox" data-k="outline" /> 縁取り</label>
        <label>縁色 <input type="color" data-k="outlineColor" /></label>
        <label>サイズ <input type="range" min="0.02" max="0.2" step="0.005" data-k="sizeFrac" /></label>
        <span class="sub-presets">
          <button type="button" data-pos="top">上</button>
          <button type="button" data-pos="mid">中</button>
          <button type="button" data-pos="bottom">下</button>
        </span>
        <label>開始 <input type="number" min="0" step="0.1" data-k="startSec" />s</label>
        <label>終了 <input type="number" min="0" step="0.1" data-k="endSec" />s</label>
        <button type="button" class="sub-del">削除</button>
      </div>`;
    listEl.appendChild(row);
    s.row = row;

    const ta = row.querySelector('textarea');
    ta.value = s.text;
    ta.addEventListener('input', () => {
      s.text = ta.value;
      renderOverlay(s);
    });

    row.querySelectorAll('[data-k]').forEach((inp) => {
      const k = inp.dataset.k;
      if (inp.type === 'checkbox') inp.checked = s[k];
      else inp.value = s[k];
      inp.addEventListener('input', () => {
        if (inp.type === 'checkbox') s[k] = inp.checked;
        else if (inp.type === 'number' || inp.type === 'range') s[k] = Number(inp.value);
        else s[k] = inp.value;
        renderOverlay(s);
      });
    });

    row.querySelectorAll('[data-pos]').forEach((btn) => {
      btn.addEventListener('click', () => {
        s.xFrac = 0.5;
        s.yFrac = btn.dataset.pos === 'top' ? 0.12 : btn.dataset.pos === 'mid' ? 0.5 : 0.88;
        renderOverlay(s);
      });
    });

    row.querySelector('.sub-del').addEventListener('click', () => remove(s));
  }

  addBtn.addEventListener('click', add);

  return {
    getData() {
      return subs
        .filter((s) => (s.text || '').trim())
        .map((s) => ({
          text: s.text,
          xFrac: s.xFrac,
          yFrac: s.yFrac,
          sizeFrac: s.sizeFrac,
          color: s.color,
          outline: s.outline,
          outlineColor: s.outlineColor,
          startSec: s.startSec,
          endSec: s.endSec,
        }));
    },
    reset() {
      subs.splice(0).forEach((s) => {
        if (s.el) s.el.remove();
        if (s.row) s.row.remove();
      });
    },
    refresh() {
      subs.forEach(renderOverlay);
    },
  };
}

// 起動時にエンジンを先読み（失敗してもUIは使えるので握りつぶす）
getFfmpeg().catch(() => {});
