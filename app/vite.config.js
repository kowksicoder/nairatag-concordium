import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

function concordiumLocalApiPlugin() {
  return {
    name: 'concordium-local-api',
    configureServer(server) {
      const env = loadEnv(server.config.mode || 'development', process.cwd(), '');
      for (const [k, v] of Object.entries(env)) {
        if (process.env[k] === undefined) process.env[k] = v;
      }
      server.middlewares.use(async (req, res, next) => {
        const urlObj = new URL(req.url || '/', 'http://localhost:5173');
        if (!urlObj.pathname.startsWith('/api/concordium/')) return next();
        const slug = urlObj.pathname.slice('/api/concordium/'.length).replace(/\/+$/, '');
        if (!slug) return next();
        let filePath = path.resolve(process.cwd(), 'api/concordium', `${slug}.js`);
        if (!fs.existsSync(filePath) && (slug.startsWith('v3/') || slug.startsWith('v2/'))) {
          filePath = path.resolve(process.cwd(), 'api/concordium', `${slug.slice(0, 2)}.js`);
        }
        if (!fs.existsSync(filePath)) {
          filePath = path.resolve(process.cwd(), 'api/concordium', `${path.basename(slug)}.js`);
        }
        if (!fs.existsSync(filePath)) return next();

        try {
          const chunks = [];
          for await (const chunk of req) chunks.push(chunk);
          const rawBody = Buffer.concat(chunks).toString('utf8');
          let parsedBody = {};
          if (rawBody) {
            try { parsedBody = JSON.parse(rawBody); } catch { parsedBody = rawBody; }
          }
          req.body = parsedBody;
          req.query = Object.fromEntries(urlObj.searchParams.entries());
          if ((slug.startsWith('v3/') || slug.startsWith('v2/')) && !req.query.operation) {
            req.query.operation = slug.slice(3);
          }

          const wrappedRes = {
            setHeader: (k, v) => res.setHeader(k, v),
            status(code) { res.statusCode = code; return this; },
            json(data) {
              if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(data));
              return this;
            },
            end(data) { res.end(data); return this; },
          };

          const mod = await import(`${pathToFileURL(filePath).href}?t=${Date.now()}`);
          await mod.default(req, wrappedRes);
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, error: err?.message || 'Local API error' }));
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), concordiumLocalApiPlugin()],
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
      '/api/concordium-agent-card': {
        target: 'https://nairatag-concordium-hazel.vercel.app',
        changeOrigin: true,
        secure: true,
      },
      '/api': { target: 'https://nairatag.ng', changeOrigin: true, secure: true },
    },
  },
});
