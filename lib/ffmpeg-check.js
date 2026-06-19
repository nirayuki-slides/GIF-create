import { spawn } from 'node:child_process';

/**
 * 指定コマンドが実行可能かを調べる（`cmd -version` を試す）。
 * @param {string} cmd
 * @returns {Promise<boolean>}
 */
function canRun(cmd) {
  return new Promise((resolve) => {
    const child = spawn(cmd, ['-version']);
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

/**
 * ffmpeg / ffprobe の存在を確認する。
 * @returns {Promise<{ffmpeg: boolean, ffprobe: boolean}>}
 */
export async function checkFfmpeg() {
  const [ffmpeg, ffprobe] = await Promise.all([
    canRun('ffmpeg'),
    canRun('ffprobe'),
  ]);
  return { ffmpeg, ffprobe };
}

/** OSごとの導入手順を返す。 */
export function installHint() {
  return [
    'ffmpeg / ffprobe が見つかりませんでした。先にインストールしてください。',
    '',
    '  macOS (Homebrew):  brew install ffmpeg',
    '  Windows (winget):  winget install Gyan.FFmpeg',
    '  Windows (choco):   choco install ffmpeg',
    '  Ubuntu/Debian:     sudo apt install ffmpeg',
    '',
    'インストール後、新しいターミナルで `ffmpeg -version` が表示されることを確認してから再実行してください。',
  ].join('\n');
}
