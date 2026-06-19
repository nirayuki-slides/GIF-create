import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/**
 * spawn でコマンドを実行し、終了を待つ。
 * stderr を蓄積してエラー時に投げる（ffmpegの診断はstderrに出る）。
 * @param {string} cmd
 * @param {string[]} args
 * @returns {Promise<{stderr: string}>}
 */
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args);
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`${cmd} がコード ${code} で終了しました:\n${stderr}`));
    });
  });
}

/**
 * ffprobe で動画のメタ情報（長さ・解像度）を取得する。
 * @param {string} inputPath
 * @returns {Promise<{duration: number, width: number, height: number}>}
 */
export async function probe(inputPath) {
  const args = [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height',
    '-show_entries', 'format=duration',
    '-of', 'json',
    inputPath,
  ];
  const json = await runCapture('ffprobe', args).catch((err) => {
    throw new Error(`動画の解析に失敗しました: ${err.message}`);
  });
  const data = JSON.parse(json);
  const stream = (data.streams && data.streams[0]) || {};
  const duration = parseFloat(data.format && data.format.duration) || 0;
  return {
    duration,
    width: stream.width || 0,
    height: stream.height || 0,
  };
}

/** stdout を文字列として取得する spawn ラッパ。 */
function runCapture(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr));
    });
  });
}

/**
 * 共通のビデオフィルタチェーンを組み立てる。
 * フェーズ2/3ではここに drawtext などを足すだけで拡張できる。
 * @param {object} opts
 * @param {number} opts.fps
 * @param {number} [opts.width] 0/未指定なら元サイズ維持
 * @returns {string} カンマ区切りのフィルタ列（palettegen/paletteuseは含まない）
 */
function buildBaseFilters({ fps, width }) {
  const filters = [`fps=${fps}`];
  if (width && width > 0) {
    // 高さ -1 でアスペクト比維持、lanczos で高品質リサイズ
    filters.push(`scale=${width}:-1:flags=lanczos`);
  }
  return filters.join(',');
}

/**
 * 動画 → GIF を 2パス（palettegen → paletteuse）で生成する。
 * GIFは256色なので、入力に最適化したパレットを使うのが高画質・低サイズの定石。
 *
 * @param {object} opts
 * @param {string} opts.inputPath  入力動画
 * @param {string} opts.palettePath 中間パレットPNGの出力先
 * @param {string} opts.outputPath  出力GIF
 * @param {number} [opts.startSec]  トリミング開始秒
 * @param {number} [opts.endSec]    トリミング終了秒
 * @param {number} opts.fps
 * @param {number} [opts.width]
 * @param {boolean} [opts.dither]   true: bayerディザ（階調滑らか）/ false: ディザ無し（サイズ減）
 * @param {boolean} [opts.loop]     true: 無限ループ / false: 1回再生
 * @returns {Promise<{size: number, outputPath: string}>}
 */
export async function videoToGif(opts) {
  const {
    inputPath,
    palettePath,
    outputPath,
    startSec,
    endSec,
    fps,
    width,
    dither = true,
    loop = true,
  } = opts;

  const base = buildBaseFilters({ fps, width });

  // -ss / -to は入力前に置くと高速シーク
  const trimArgs = [];
  if (typeof startSec === 'number' && startSec > 0) {
    trimArgs.push('-ss', String(startSec));
  }
  if (typeof endSec === 'number' && endSec > 0) {
    trimArgs.push('-to', String(endSec));
  }

  // --- pass 1: パレット生成 ---
  const pass1 = [
    '-y',
    ...trimArgs,
    '-i', inputPath,
    '-vf', `${base},palettegen=stats_mode=diff`,
    palettePath,
  ];
  await run('ffmpeg', pass1);

  // --- pass 2: パレット適用してGIF生成 ---
  const ditherSpec = dither ? 'bayer:bayer_scale=3' : 'none';
  const pass2 = [
    '-y',
    ...trimArgs,
    '-i', inputPath,
    '-i', palettePath,
    '-lavfi', `${base}[x];[x][1:v]paletteuse=dither=${ditherSpec}`,
    '-loop', loop ? '0' : '-1',
    outputPath,
  ];
  await run('ffmpeg', pass2);

  const { size } = await stat(outputPath);
  return { size, outputPath: path.resolve(outputPath) };
}
