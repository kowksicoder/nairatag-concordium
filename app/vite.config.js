import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^jsonwebtoken$/,
        replacement: path.resolve(process.cwd(), 'src/shims/circle-social-jwt.js'),
      },
    ],
  },
  optimizeDeps: {
    include: ['react', 'react-dom/client', 'lucide-react', 'canvas-confetti', 'viem'],
  },
  build: {
    minify: 'oxc',
    chunkSizeWarningLimit: 2000,
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api/concordium/': {
        target: 'https://nairatag-concordium-hazel.vercel.app',
        changeOrigin: true,
        secure: true,
      },
      '/api/concordium-agent-card': {
        target: 'https://nairatag-concordium-hazel.vercel.app',
        changeOrigin: true,
        secure: true,
      },
      '/api/concordium/link-permit': {
        target: 'https://nairatag-concordium-hazel.vercel.app',
        changeOrigin: true,
        secure: true,
      },
      '/api': { target: 'https://nairatag.ng', changeOrigin: true, secure: true },
    },
  },
});
