import { spawn } from 'node:child_process';
import { stat, mkdir } from 'node:fs/promises';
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
 * フィルタグラフ内の値をシングルクォートで囲み、内部の `'` と `\` をエスケープする。
 * （カンマやコロンを含む式・パスを1つの値として安全に渡すため）
 */
function quoteFilterValue(v) {
  return `'${String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * フィルタに渡すファイルパスを正規化する。
 * Windowsのバックスラッシュは drawtext で扱いづらいのでスラッシュに統一する
 * （ffmpegはWindowsでも `C:/...` 形式を解釈できる）。
 */
function filterPath(p) {
  return String(p).replace(/\\/g, '/');
}

/**
 * 字幕（drawtext）フィルタ列を組み立てる。1字幕 = 1つの drawtext 文字列。
 * テキスト本文は textfile 方式（呼び出し側が tmp に書き出したパスを渡す）で、
 * 特殊文字のエスケープを回避する。drawtext は base（scale 後）に追加されるため
 * fontsize は出力px基準、x/y は出力フレームの w/h を使った式で中心配置する。
 *
 * @param {Array<object>} subtitles 各要素: { textfile, fontSize, color, xFrac, yFrac,
 *                                            outline(bool), outlineColor, borderW,
 *                                            startSec, endSec }
 * @param {string} fontPath fontfile に渡す絶対パス
 * @returns {string[]} drawtext フィルタ文字列の配列
 */
export function buildSubtitleFilters(subtitles, fontPath) {
  return subtitles.map((s) => {
    const opts = [
      `fontfile=${quoteFilterValue(filterPath(fontPath))}`,
      `textfile=${quoteFilterValue(filterPath(s.textfile))}`,
      // テキストを文字どおり描画（%, : , \ などの展開を無効化）
      `expansion=none`,
      `fontsize=${Math.max(1, Math.round(s.fontSize))}`,
      `fontcolor=${quoteFilterValue(s.color || 'white')}`,
      // 中心アンカーで配置（text_w/text_h は描画テキストの実寸）
      `x=${quoteFilterValue(`(w*${s.xFrac})-(text_w/2)`)}`,
      `y=${quoteFilterValue(`(h*${s.yFrac})-(text_h/2)`)}`,
    ];
    if (s.outline) {
      opts.push(`borderw=${Math.max(1, Math.round(s.borderW))}`);
      opts.push(`bordercolor=${quoteFilterValue(s.outlineColor || 'black')}`);
    }
    // 表示時間（指定があるときのみ）。値はクォートしてカンマ衝突を防ぐ
    if (typeof s.startSec === 'number' || typeof s.endSec === 'number') {
      const a = s.startSec || 0;
      const b = typeof s.endSec === 'number' && s.endSec > 0 ? s.endSec : 1e9;
      opts.push(`enable=${quoteFilterValue(`between(t,${a},${b})`)}`);
    }
    return `drawtext=${opts.join(':')}`;
  });
}

/**
 * 2パス（palettegen → paletteuse）でGIFを生成する共通コア。
 * 入力の指定方法（動画 / 連番画像）だけが異なるので、入力args列を受け取る形にして
 * 全フェーズで再利用する。フェーズ3の字幕は extraFilters に drawtext を渡すだけで足せる。
 *
 * @param {object} opts
 * @param {string[]} opts.inputArgs   先頭入力を指定するffmpeg引数列（例: ['-i', 'in.mp4'] や ['-framerate','15','-i','f%05d.png']）
 * @param {string} opts.palettePath   中間パレットPNGの出力先
 * @param {string} opts.outputPath    出力GIF
 * @param {number} opts.fps
 * @param {number} [opts.width]
 * @param {boolean} [opts.dither]
 * @param {boolean} [opts.loop]
 * @param {string[]} [opts.extraFilters] base の後ろに足す追加フィルタ（例: drawtext=...）
 * @returns {Promise<{size: number, outputPath: string}>}
 */
async function twoPassGif(opts) {
  const {
    inputArgs,
    palettePath,
    outputPath,
    fps,
    width,
    dither = true,
    loop = true,
    extraFilters = [],
  } = opts;

  const baseParts = [buildBaseFilters({ fps, width }), ...extraFilters].filter(Boolean);
  const base = baseParts.join(',');

  // --- pass 1: パレット生成 ---
  await run('ffmpeg', [
    '-y',
    ...inputArgs,
    '-vf', `${base},palettegen=stats_mode=diff`,
    palettePath,
  ]);

  // --- pass 2: パレット適用してGIF生成 ---
  const ditherSpec = dither ? 'bayer:bayer_scale=3' : 'none';
  await run('ffmpeg', [
    '-y',
    ...inputArgs,
    '-i', palettePath,
    '-lavfi', `${base}[x];[x][1:v]paletteuse=dither=${ditherSpec}`,
    '-loop', loop ? '0' : '-1',
    outputPath,
  ]);

  const { size } = await stat(outputPath);
  return { size, outputPath: path.resolve(outputPath) };
}

/**
 * 動画 → GIF を生成する。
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
  const { inputPath, startSec, endSec, ...rest } = opts;

  // -ss / -to は入力前に置くと高速シーク
  const inputArgs = [];
  if (typeof startSec === 'number' && startSec > 0) {
    inputArgs.push('-ss', String(startSec));
  }
  if (typeof endSec === 'number' && endSec > 0) {
    inputArgs.push('-to', String(endSec));
  }
  inputArgs.push('-i', inputPath);

  return twoPassGif({ inputArgs, ...rest });
}

/**
 * 入力画像群を連番PNG（f%05d.png）に正規化する。
 * 形式（jpg/png/webp等）が混在していても、各画像をデコードしてPNGに揃える。
 * さらに target を渡すと、全フレームを同一寸法（GIFの必須条件）に揃える：
 * アスペクト比を保って縮小し、余白は中央パディングする（アスペクトが違う画像は黒帯）。
 *
 * @param {string[]} imagePaths  入力順に並んだ画像パス
 * @param {string} framesDir     正規化後のフレーム出力ディレクトリ
 * @param {{width:number,height:number}} [target]  揃える基準寸法（通常は1枚目の解像度）
 * @returns {Promise<{pattern: string, count: number}>}
 */
export async function normalizeFrames(imagePaths, framesDir, target) {
  await mkdir(framesDir, { recursive: true });
  const tw = target && target.width;
  const th = target && target.height;
  // 基準寸法が分かるなら全フレームを同寸法へ（サイズ不一致による失敗を防ぐ）
  const vf =
    tw && th
      ? `scale=${tw}:${th}:force_original_aspect_ratio=decrease,` +
        `pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`
      : null;
  let i = 1;
  for (const src of imagePaths) {
    const out = path.join(framesDir, `f${String(i).padStart(5, '0')}.png`);
    const args = ['-y', '-i', src];
    if (vf) args.push('-vf', vf);
    args.push(out);
    await run('ffmpeg', args).catch((err) => {
      throw new Error(`画像の読み込みに失敗しました（${path.basename(src)}）: ${err.message}`);
    });
    i++;
  }
  return { pattern: path.join(framesDir, 'f%05d.png'), count: imagePaths.length };
}

/**
 * 連番画像 → GIF を生成する。各画像を1フレームとして fps の速度で再生する。
 * @param {object} opts
 * @param {string} opts.pattern     連番PNGのパターン（normalizeFrames の戻り値）
 * @param {string} opts.palettePath 中間パレットPNGの出力先
 * @param {string} opts.outputPath  出力GIF
 * @param {number} opts.fps         1秒あたりのフレーム数（= 各画像 1/fps 秒表示）
 * @param {number} [opts.width]
 * @param {boolean} [opts.dither]
 * @param {boolean} [opts.loop]
 * @returns {Promise<{size: number, outputPath: string}>}
 */
export async function imagesToGif(opts) {
  const { pattern, fps, ...rest } = opts;
  // -framerate を入力前に置くと、各画像の表示時間が 1/fps になる
  const inputArgs = ['-framerate', String(fps), '-i', pattern];
  return twoPassGif({ inputArgs, fps, ...rest });
}
