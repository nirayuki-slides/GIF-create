import { defineConfig } from 'vite';

// GitHub Pages のサブパス（https://<user>.github.io/GIF-create/）で動くよう
// 相対パス出力にする。publicDir は旧サーバー用の public/ を取り込まないよう無効化。
export default defineConfig({
  base: './',
  publicDir: false,
  build: {
    outDir: 'dist',
    target: 'es2020',
  },
});
