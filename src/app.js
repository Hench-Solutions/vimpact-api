import express from 'express';
import cors from 'cors';
import path from 'node:path';
import swaggerUi from 'swagger-ui-express';
import { config } from './config.js';
import { initStorage, getStorage } from './storage/index.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/user.js';
import gatePassRoutes from './routes/gatePass.js';
import { openApiSpec } from './openapi.js';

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

// Versioned API (matches [Route("v{version:apiVersion}/[controller]")])
app.use('/v1/Auth', authRoutes);
app.use('/v1/User', userRoutes);
app.use('/v1/GatePass', gatePassRoutes);

// Serve gate-pass photos at /gatepass/** (parity with ASP.NET UseStaticFiles wwwroot)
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
app.get('/swagger/v1/swagger.json', (_req, res) => res.json(openApiSpec));

// Swagger UI at root — same as .NET RoutePrefix = ""
app.use('/', swaggerUi.serve, swaggerUi.setup(openApiSpec, { customSiteTitle: 'Vimpact Gate API' }));

// Global exception handler — same envelope as .NET UseExceptionHandler
app.use((err, _req, res, _next) => {
  console.error(err);
  const msg = err?.message || 'An unexpected error occurred.';
  res.status(500).json({
    errorObj: [{ errorCode: 500, errorMessage: msg }],
    responseObj: null,
  });
});

export async function createApp() {
  await initStorage();
  return app;
}

export default app;
