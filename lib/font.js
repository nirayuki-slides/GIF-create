import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants } from 'node:fs';

/** ファイルが読めるか。 */
async function exists(p) {
  try {
    await access(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

/** `fc-match -f '%{file}' :lang=ja` で日本語対応フォントのパスを得る（fontconfigがある環境）。 */
function fcMatchJa() {
  return new Promise((resolve) => {
    const child = spawn('fc-match', ['-f', '%{file}', ':lang=ja']);
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.on('error', () => resolve(null));
    child.on('close', (code) => resolve(code === 0 && out.trim() ? out.trim() : null));
  });
}

// OS別の既知フォントパス（日本語が出せるものを優先）。
const KNOWN_FONTS = [
  // macOS
  '/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc',
  '/System/Library/Fonts/Hiragino Sans GB.ttc',
  '/Library/Fonts/Arial Unicode.ttf',
  '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
  // Windows
  'C:\\Windows\\Fonts\\meiryo.ttc',
  'C:\\Windows\\Fonts\\YuGothM.ttc',
  'C:\\Windows\\Fonts\\YuGothR.ttc',
  'C:\\Windows\\Fonts\\msgothic.ttc',
  // Linux
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
  '/usr/share/fonts/opentype/noto/NotoSansCJKjp-Regular.otf',
  '/usr/share/fonts/opentype/ipafont-gothic/ipag.ttf',
  '/usr/share/fonts/truetype/fonts-japanese-gothic.ttf',
];

let cached;

/**
 * 字幕に使う日本語対応フォントのパスを解決する。
 * 1) GIF_FONT 環境変数 → 2) fc-match :lang=ja → 3) OS別の既知パス
 * 見つからなければ null（呼び出し側で案内）。結果はキャッシュ。
 * @returns {Promise<string|null>}
 */
export async function resolveFont() {
  if (cached !== undefined) return cached;

  // 1) 明示指定
  const env = process.env.GIF_FONT;
  if (env && (await exists(env))) {
    cached = env;
    return cached;
  }

  // 2) fontconfig
  const fc = await fcMatchJa();
  if (fc && (await exists(fc))) {
    cached = fc;
    return cached;
  }

  // 3) 既知パス
  for (const p of KNOWN_FONTS) {
    if (await exists(p)) {
      cached = p;
      return cached;
    }
  }

  cached = null;
  return cached;
}

/** フォント未検出時の案内文。 */
export function fontHint() {
  return [
    '字幕用の日本語フォントが見つかりませんでした。',
    '環境変数 GIF_FONT にフォントファイル（.ttf/.otf/.ttc）の絶対パスを指定してください。',
    '',
    '  例 (macOS):  GIF_FONT="/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc" npm start',
    '  例 (Linux):  sudo apt install fonts-noto-cjk  （導入後は自動検出されます）',
    '',
    '字幕を使わない変換はフォント無しでも動作します。',
  ].join('\n');
}
