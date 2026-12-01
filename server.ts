import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function parseCliArg(flag: string): string | undefined {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === flag && argv[i + 1]) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return undefined;
}

const cliPort = Number(parseCliArg('--port'));
const envPort = Number(process.env.PORT);
const isProd = process.env.NODE_ENV === 'production';
// Always default dev server to port 3000 (avoiding Cloud Run nginx PORT=8080 collision)
const PORT =
  Number.isFinite(cliPort) && cliPort > 0
    ? cliPort
    : isProd && Number.isFinite(envPort) && envPort > 0
    ? envPort
    : Number.isFinite(envPort) && envPort > 0 && envPort !== 8080
    ? envPort
    : 3000;
const HOST = parseCliArg('--host') || process.env.HOST || '0.0.0.0';

async function createServer() {
  const app = express();
  const httpServer = createHttpServer(app);
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      mode: 'zero-cost-offline-first',
    });
  });

  // Frontend serving: Vite dev middleware in development, static dist/ in production
  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      plugins: disableHmr
        ? [
            {
              name: 'vade-disable-hmr-client-ws',
              enforce: 'post',
              transform(code: string, id: string) {
                if (id.replace(/\\/g, '/').endsWith('/vite/dist/client/client.mjs')) {
                  return code.replace(
                    /const transport = normalizeModuleRunnerTransport\(\(\(\) => \{[\s\S]*?\}\)\(\)\);/,
                    'const transport = normalizeModuleRunnerTransport({ async connect() {}, async disconnect() {}, send() {} });'
                  );
                }
                return null;
              },
            },
          ]
        : [],
      server: {
        middlewareMode: true,
        allowedHosts: true,
        // Attach Vite 8 WebSocket + HMR directly to the Express HTTP server on port 3000
        // (and Cloud Run HTTPS proxy) instead of falling back to unreachable port 24678.
        hmr: disableHmr ? false : { server: httpServer },
        ws: disableHmr ? false : { server: httpServer },
        watch: disableHmr ? null : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, HOST, () => {
    console.log(`[Vade] Server listening on http://${HOST}:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('[Vade] Fatal server startup error:', err);
  process.exit(1);
});
