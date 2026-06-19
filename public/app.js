'use strict';

const $ = (id) => document.getElementById(id);

// --- 共通: 結果/エラー表示 ---
const resultSection = $('result');
const progress = $('progress');
const resultBody = $('resultBody');
const resultImg = $('resultImg');
const resultMeta = $('resultMeta');
const downloadBtn = $('downloadBtn');
const errorBox = $('error');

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
  resultSection.scrollIntoView({ behavior: 'smooth' });
}

function showResult({ outId, size }, metaText) {
  const url = `/api/output/${outId}`;
  resultImg.src = url;
  downloadBtn.href = `${url}?download=1`;
  resultMeta.textContent = `ファイルサイズ ${fmtSize(size)}${metaText ? ' ／ ' + metaText : ''}`;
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

// --- タブ切り替え ---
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
 * 動画モード
 * ========================================================= */
const vstate = { id: null, duration: 0, srcWidth: 0, srcHeight: 0 };

const dropzone = $('dropzone');
const fileInput = $('fileInput');
const editor = $('editor');
const video = $('video');
const meta = $('meta');
const startRange = $('startRange');
const endRange = $('endRange');
const startLabel = $('startLabel');
const endLabel = $('endLabel');

// 動画用 字幕エディタ。表示時間の既定はトリミング後の長さ。
const videoSubs = createSubtitleEditor({
  overlay: $('videoOverlay'),
  listEl: $('videoSubList'),
  addBtn: $('videoSubAdd'),
  getDuration: () => Math.max(0, Number(endRange.value) - Number(startRange.value)),
});
// 動画の表示サイズが決まったら字幕プレビューを再計算
video.addEventListener('loadedmetadata', () => videoSubs.refresh());

$('pickBtn').addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', (e) => {
  if (e.target === dropzone || e.target.classList.contains('dropzone-inner')) fileInput.click();
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) uploadVideo(fileInput.files[0]);
});
setupDnd(dropzone, (files) => {
  if (files[0]) uploadVideo(files[0]);
});

async function uploadVideo(file) {
  showError('');
  const fd = new FormData();
  fd.append('video', file);
  try {
    $('pickBtn').disabled = true;
    $('pickBtn').textContent = '解析中…';
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'アップロードに失敗しました。');

    vstate.id = data.id;
    vstate.duration = data.duration;
    vstate.srcWidth = data.width;
    vstate.srcHeight = data.height;
    if (video.src) URL.revokeObjectURL(video.src);
    video.src = URL.createObjectURL(file);
    setupTrim(data.duration);
    meta.textContent = `長さ ${fmtTime(data.duration)}s ／ ${data.width}×${data.height}px`;

    dropzone.classList.add('hidden');
    editor.classList.remove('hidden');
    resultSection.classList.add('hidden');
  } catch (err) {
    showError(err.message);
  } finally {
    $('pickBtn').disabled = false;
    $('pickBtn').textContent = 'ファイルを選択';
  }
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
  showProgress();
  const payload = {
    id: vstate.id,
    startSec: Number(startRange.value),
    endSec: Number(endRange.value),
    fps: Number($('fps').value),
    width: Number($('width').value) || 0,
    dither: $('dither').checked,
    loop: $('loop').checked,
    subtitles: videoSubs.getData(),
  };
  try {
    const data = await postJson('/api/convert', payload);
    const w = payload.width || vstate.srcWidth;
    showResult(data, `幅 ${w}px ／ ${payload.fps}fps`);
  } catch (err) {
    showError(err.message);
  }
});

$('resetBtn').addEventListener('click', () => {
  vstate.id = null;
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
const istate = { id: null, count: 0, srcWidth: 0, srcHeight: 0, urls: [], mainUrl: null };

const imgDropzone = $('imgDropzone');
const imgFileInput = $('imgFileInput');
const imgEditor = $('imgEditor');
const thumbs = $('thumbs');
const imgMeta = $('imgMeta');
const imgPreviewMain = $('imgPreviewMain');

// 連番画像用 字幕エディタ。表示時間の既定はGIF全体（枚数 ÷ fps）。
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
  if (imgFileInput.files.length) uploadImages(imgFileInput.files);
});
setupDnd(imgDropzone, (files) => {
  const imgs = files.filter((f) => f.type.startsWith('image/'));
  if (imgs.length) uploadImages(imgs);
});

async function uploadImages(fileList) {
  showError('');
  const files = Array.from(fileList);
  const fd = new FormData();
  for (const f of files) fd.append('images', f);
  try {
    $('imgPickBtn').disabled = true;
    $('imgPickBtn').textContent = 'アップロード中…';
    const res = await fetch('/api/upload-images', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'アップロードに失敗しました。');

    clearThumbUrls();
    istate.id = data.id;
    istate.count = data.count;
    istate.srcWidth = data.width;
    istate.srcHeight = data.height;
    renderThumbs(files);
    // 1枚目を字幕配置用のメインプレビューに
    if (istate.mainUrl) URL.revokeObjectURL(istate.mainUrl);
    istate.mainUrl = URL.createObjectURL(files[0]);
    imgPreviewMain.src = istate.mainUrl;
    imgMeta.textContent = `${data.count}枚 ／ 1枚目 ${data.width}×${data.height}px`;

    imgDropzone.classList.add('hidden');
    imgEditor.classList.remove('hidden');
    resultSection.classList.add('hidden');
  } catch (err) {
    showError(err.message);
  } finally {
    $('imgPickBtn').disabled = false;
    $('imgPickBtn').textContent = '画像を選択（複数可）';
  }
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

$('imgConvertBtn').addEventListener('click', async () => {
  showProgress();
  const payload = {
    id: istate.id,
    fps: Number($('imgFps').value),
    width: Number($('imgWidth').value) || 0,
    dither: $('imgDither').checked,
    loop: $('imgLoop').checked,
    subtitles: imgSubs.getData(),
  };
  try {
    const data = await postJson('/api/convert-images', payload);
    const w = payload.width || istate.srcWidth;
    showResult(data, `${istate.count}枚 ／ 幅 ${w}px ／ ${payload.fps}fps`);
  } catch (err) {
    showError(err.message);
  }
});

$('imgResetBtn').addEventListener('click', () => {
  istate.id = null;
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
async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '処理に失敗しました。');
  return data;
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

const clamp01 = (n) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

/* =========================================================
 * 字幕エディタ（動画・連番画像で共有）
 *   - プレビュー上にドラッグ可能なテキストを重ねる
 *   - 位置/サイズは「割合」で保持しWYSIWYG（出力px換算はサーバ側）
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
      // ドラッグ中だけリスナーを張り、離したら外す（蓄積を防ぐ）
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
