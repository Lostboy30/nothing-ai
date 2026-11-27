/**
 * Nothing.Ai Studio Server (Thin Static & Dev Host — Zero AI API Keys Required)
 * Developer & Creator: LOST DEVELOPER
 */
import express from 'express';
import type { Request, Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Serve ONNX Runtime WASM binaries locally in dev mode (production dist/ort/ is bundled by Vite)
  const ortDistDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  app.use(
    '/ort',
    express.static(ortDistDir, {
      maxAge: '7d',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        } else if (filePath.endsWith('.mjs') || filePath.endsWith('.js')) {
          res.setHeader('Content-Type', 'application/javascript');
        }
      },
    })
  );

  // Optional same-origin fallback mirror for public Apache-2.0 segmentation weights
  const streamModelProxy = async (upstreamUrl: string, res: Response) => {
    try {
      const upstream = await fetch(upstreamUrl, { redirect: 'follow' });
      if (!upstream.ok || !upstream.body) {
        res.status(upstream.status || 502).json({ error: 'Unable to fetch segmentation model.' });
        return;
      }
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'public, max-age=604800');
      const { Readable } = await import('node:stream');
      Readable.fromWeb(upstream.body as never).pipe(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model proxy error.';
      res.status(502).json({ error: msg });
    }
  };

  app.get('/api/models/modnet', async (_req: Request, res: Response) => {
    await streamModelProxy(
      'https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx',
      res
    );
  });

  app.get('/api/models/ormbg', async (_req: Request, res: Response) => {
    await streamModelProxy(
      'https://huggingface.co/onnx-community/ormbg-ONNX/resolve/main/onnx/model_quantized.onnx',
      res
    );
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, mode: 'online-client', apiKeyRequired: false });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Nothing.Ai studio server running at http://localhost:${PORT}`);
  });
}

startServer();
