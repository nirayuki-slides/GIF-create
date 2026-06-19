'use strict';

const $ = (id) => document.getElementById(id);

const state = {
  id: null,
  duration: 0,
  srcWidth: 0,
  srcHeight: 0,
};

// --- 要素参照 ---
const dropzone = $('dropzone');
const fileInput = $('fileInput');
const editor = $('editor');
const video = $('video');
const meta = $('meta');
const startRange = $('startRange');
const endRange = $('endRange');
const startLabel = $('startLabel');
const endLabel = $('endLabel');
const resultSection = $('result');
const progress = $('progress');
const resultBody = $('resultBody');
const resultImg = $('resultImg');
const resultMeta = $('resultMeta');
const downloadBtn = $('downloadBtn');
const errorBox = $('error');

// --- ユーティリティ ---
function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
function fmtTime(s) {
  return Number(s).toFixed(2);
}

// --- 入力（選択 / D&D） ---
$('pickBtn').addEventListener('click', () => fileInput.click());
dropzone.addEventListener('click', (e) => {
  if (e.target === dropzone || e.target.classList.contains('dropzone-inner')) {
    fileInput.click();
  }
});
fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) uploadFile(fileInput.files[0]);
});
['dragover', 'dragenter'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  })
);
['dragleave', 'drop'].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
  })
);
dropzone.addEventListener('drop', (e) => {
  const file = e.dataTransfer.files[0];
  if (file) uploadFile(file);
});

async function uploadFile(file) {
  showError('');
  const fd = new FormData();
  fd.append('video', file);
  try {
    setBusyDropzone(true);
    const res = await fetch('/api/upload', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'アップロードに失敗しました。');

    state.id = data.id;
    state.duration = data.duration;
    state.srcWidth = data.width;
    state.srcHeight = data.height;

    video.src = URL.createObjectURL(file);
    setupTrim(data.duration);
    meta.textContent = `長さ ${fmtTime(data.duration)}s ／ ${data.width}×${data.height}px`;

    dropzone.classList.add('hidden');
    editor.classList.remove('hidden');
    resultSection.classList.add('hidden');
  } catch (err) {
    showError(err.message);
  } finally {
    setBusyDropzone(false);
  }
}

function setBusyDropzone(busy) {
  $('pickBtn').disabled = busy;
  $('pickBtn').textContent = busy ? '解析中…' : 'ファイルを選択';
}

// --- トリミング ---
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
    en = Math.min(state.duration, Number(startRange.value) + Number(endRange.step));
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

// --- 変換 ---
$('convertBtn').addEventListener('click', convert);
$('resetBtn').addEventListener('click', reset);

async function convert() {
  showError('');
  resultSection.classList.remove('hidden');
  resultBody.classList.add('hidden');
  progress.classList.remove('hidden');
  resultSection.scrollIntoView({ behavior: 'smooth' });

  const payload = {
    id: state.id,
    startSec: Number(startRange.value),
    endSec: Number(endRange.value),
    fps: Number($('fps').value),
    width: Number($('width').value) || 0,
    dither: $('dither').checked,
    loop: $('loop').checked,
  };

  try {
    const res = await fetch('/api/convert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '変換に失敗しました。');

    const url = `/api/output/${data.outId}`;
    resultImg.src = url;
    downloadBtn.href = `${url}?download=1`;
    const w = payload.width || state.srcWidth;
    resultMeta.textContent = `ファイルサイズ ${fmtSize(data.size)} ／ 幅 ${w}px ／ ${payload.fps}fps`;

    progress.classList.add('hidden');
    resultBody.classList.remove('hidden');
  } catch (err) {
    progress.classList.add('hidden');
    showError(err.message);
  }
}

function reset() {
  state.id = null;
  fileInput.value = '';
  if (video.src) URL.revokeObjectURL(video.src);
  video.removeAttribute('src');
  editor.classList.add('hidden');
  resultSection.classList.add('hidden');
  dropzone.classList.remove('hidden');
  showError('');
}

function showError(msg) {
  if (!msg) {
    errorBox.classList.add('hidden');
    errorBox.textContent = '';
  } else {
    // エラー表示時は結果セクション（進捗・結果本体は隠す）を出してメッセージを見せる
    resultSection.classList.remove('hidden');
    progress.classList.add('hidden');
    resultBody.classList.add('hidden');
    errorBox.classList.remove('hidden');
    errorBox.textContent = msg;
    resultSection.scrollIntoView({ behavior: 'smooth' });
  }
}
