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
  editor.classList.add('hidden');
  resultSection.classList.add('hidden');
  dropzone.classList.remove('hidden');
  showError('');
});

/* =========================================================
 * 連番画像モード
 * ========================================================= */
const istate = { id: null, count: 0, srcWidth: 0, srcHeight: 0, urls: [] };

const imgDropzone = $('imgDropzone');
const imgFileInput = $('imgFileInput');
const imgEditor = $('imgEditor');
const thumbs = $('thumbs');
const imgMeta = $('imgMeta');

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
  thumbs.innerHTML = '';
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
