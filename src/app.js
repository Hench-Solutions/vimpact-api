import express from 'express';
import cors from 'cors';
import path from 'node:path';
import { config } from './config/index.js';
import { openApiSpec } from './config/openapi.js';
import { swaggerHtml } from './swaggerHtml.js';
import { getStorage } from './services/storage/index.js';
import { errorHandler } from './middleware/error.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/user.js';
import gatePassRoutes from './routes/gatePass.js';

const app = express();

const corsOrigin = config.corsOrigin;
app.use(
  cors({
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

app.use('/v1/Auth', authRoutes);
app.use('/v1/User', userRoutes);
app.use('/v1/GatePass', gatePassRoutes);

// Stream photos from local disk or Azure Blob at /gatepass/** (DB stores relative paths).
app.use(`/${config.photo.urlPrefix}`, async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  try {
    const relativePath = `/${config.photo.urlPrefix}${req.path}`;
    const storage = getStorage();
    const bytes = await storage.readByRelativePath(relativePath);
    const ext = path.extname(relativePath).toLowerCase();
    const types = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.pdf': 'application/pdf',
    };
    res.setHeader('Content-Type', types[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(bytes);
  } catch {
    return res.status(404).send('Not found');
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/openapi.json', (_req, res) => res.json(openApiSpec));
app.get('/swagger/v1/swagger.json', (_req, res) => res.json(openApiSpec));
app.get('/', (_req, res) => {
  res.type('html').send(swaggerHtml('/openapi.json'));
});

app.use(errorHandler);

export async function createApp() {
  return app;
}

export default app;
