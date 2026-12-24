import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 生产构建注入 CSP（开发模式下 React Refresh 需要内联脚本，故只在 build 时注入；放行 Font Awesome CDN 图标样式与字体）
const CSP =
  "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; script-src 'self'; connect-src 'self'; font-src 'self' data: https://cdnjs.cloudflare.com; object-src 'none'; base-uri 'self'";
const cspPlugin = {
  name: 'pptw-csp',
  apply: 'build' as const,
  transformIndexHtml: (html: string) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
};

// 保留浏览器原本的 Host，服务端靠它核对请求是否来自本站
const api = { target: process.env.PPTW_API ?? 'http://127.0.0.1:8787', changeOrigin: false };
export default defineConfig({
  plugins: [react(), cspPlugin],
  server: { port: 5173, proxy: { '/api': api, '/assets': api, '/renders': api, '/s/': api } },
  build: { outDir: 'dist', assetsDir: 'static', chunkSizeWarningLimit: 1500 },
});
