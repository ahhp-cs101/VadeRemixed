import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_TTS_VOICES = new Set(['Kore', 'Zephyr', 'Charon', 'Puck', 'Fenrir']);
const MAX_TTS_TEXT_CHARS = 1800;

// speechMetadata and speechConfig require v1beta (SDK 3.0+ defaults to v1).
const geminiApiKey = process.env.GEMINI_API_KEY?.trim() ?? '';
const ttsAi = geminiApiKey
  ? new GoogleGenAI({
      apiKey: geminiApiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    })
  : null;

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

const DEFAULT_TTS_SAMPLE_RATE = 24000;

function parseSampleRateFromAudioMime(mimeType: string | undefined): number {
  if (!mimeType) return DEFAULT_TTS_SAMPLE_RATE;
  const match = mimeType.match(/rate=(\d{4,6})/i);
  if (!match) return DEFAULT_TTS_SAMPLE_RATE;
  const rate = Number(match[1]);
  return Number.isFinite(rate) && rate >= 8000 && rate <= 96000 ? rate : DEFAULT_TTS_SAMPLE_RATE;
}

function wrapPcmAsWav(pcmBuffer: Buffer, sampleRate = DEFAULT_TTS_SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.byteLength;

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function isRiffWavBuffer(buf: Buffer): boolean {
  return (
    buf.byteLength >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

function normalizeTtsAudioPayload(
  rawBuffer: Buffer,
  mimeType: string | undefined
): { buffer: Buffer; contentType: string } {
  const cleanMime = (mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (isRiffWavBuffer(rawBuffer)) {
    return { buffer: rawBuffer, contentType: 'audio/wav' };
  }
  if (
    cleanMime === 'audio/mpeg' ||
    cleanMime === 'audio/mp3' ||
    cleanMime === 'audio/ogg' ||
    cleanMime === 'audio/webm'
  ) {
    return { buffer: rawBuffer, contentType: cleanMime };
  }
  const sampleRate = parseSampleRateFromAudioMime(mimeType);
  return { buffer: wrapPcmAsWav(rawBuffer, sampleRate), contentType: 'audio/wav' };
}

function toSafeTtsErrorMessage(err: unknown): { status: number; message: string } {
  const rawMsg = err instanceof Error ? err.message : '';
  const statusMatch = rawMsg.match(/\b(400|401|403|404|429|500|502|503)\b/);
  const statusCode = statusMatch ? Number(statusMatch[1]) : 502;
  if (statusCode === 429 || /RESOURCE_EXHAUSTED|quota/i.test(rawMsg)) {
    return { status: 429, message: 'Neural speech quota exceeded; using offline device voice.' };
  }
  if (statusCode === 401 || statusCode === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(rawMsg)) {
    return { status: 503, message: 'Neural speech service credentials need attention.' };
  }
  return { status: 502, message: 'Neural speech synthesis temporarily unavailable.' };
}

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
      neuralTtsAvailable: Boolean(ttsAi),
    });
  });

  app.post('/api/tts/speak', async (req: Request, res: Response) => {
    if (!ttsAi) {
      res.status(503).json({
        error: 'Neural speech key is not configured on this server.',
        fallback: 'device',
      });
      return;
    }

    const body = (req.body ?? {}) as {
      text?: unknown;
      voice?: unknown;
      style?: unknown;
    };
    const rawText = typeof body.text === 'string' ? body.text.replace(/\s+/g, ' ').trim() : '';
    if (!rawText) {
      res.status(400).json({ error: 'Text is required for speech synthesis.' });
      return;
    }
    if (rawText.length > MAX_TTS_TEXT_CHARS) {
      res.status(400).json({
        error: `Speech chunk exceeds ${MAX_TTS_TEXT_CHARS} characters.`,
      });
      return;
    }

    const requestedVoice = typeof body.voice === 'string' ? body.voice.trim() : 'Kore';
    const voiceName = ALLOWED_TTS_VOICES.has(requestedVoice) ? requestedVoice : 'Kore';
    const style =
      typeof body.style === 'string' && body.style.trim().length > 0
        ? body.style.trim().slice(0, 180)
        : 'Calm, articulate clinical educator reading medical reference text clearly at a steady pace';

    try {
      const response = await ttsAi.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: rawText,
                speechMetadata: {
                  style,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName,
              },
            },
          },
        },
      });

      const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
      const base64Audio = inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({
          error: 'No audio payload returned from neural speech service.',
          fallback: 'device',
        });
        return;
      }

      const rawBuffer = Buffer.from(base64Audio, 'base64');
      if (rawBuffer.byteLength === 0) {
        res.status(502).json({
          error: 'Empty audio payload returned from neural speech service.',
          fallback: 'device',
        });
        return;
      }

      const { buffer, contentType } = normalizeTtsAudioPayload(rawBuffer, inlineData?.mimeType);
      res.status(200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', String(buffer.byteLength));
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      const safeErr = toSafeTtsErrorMessage(err);
      res.status(safeErr.status).json({
        error: safeErr.message,
        fallback: 'device',
      });
    }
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
