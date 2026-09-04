import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');

function env(key, fallback = undefined) {
  const v = process.env[key];
  if (v === undefined || v === null || v === '') return fallback;
  return v;
}

function requireEnv(key) {
  const v = env(key);
  if (v === undefined) {
    throw new Error(
      `Missing required env var ${key}. Copy .env.example to .env and set values (see README).`,
    );
  }
  return v;
}

const dbConnect = requireEnv('DB_CONNECT');
const jwtSecret = requireEnv('JWT_SECRET');

const photoStoragePath = env('PHOTO_STORAGE_PATH', '.data/gatepass');
const resolvedPhotoPath = path.isAbsolute(photoStoragePath)
  ? photoStoragePath
  : path.resolve(projectRoot, photoStoragePath);

// Last path segment becomes the public URL prefix (/gatepass/**).
const urlPrefix = photoStoragePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'gatepass';

const photoProvider = env('PHOTO_STORAGE_PROVIDER', 'local').toLowerCase();
if (!['local', 'azure'].includes(photoProvider)) {
  throw new Error(`PHOTO_STORAGE_PROVIDER must be "local" or "azure" (got "${photoProvider}").`);
}

const azureConnectionString = env('AZURE_STORAGE_CONNECTION_STRING', '');
if (photoProvider === 'azure' && !azureConnectionString) {
  throw new Error(
    'AZURE_STORAGE_CONNECTION_STRING is required when PHOTO_STORAGE_PROVIDER=azure.',
  );
}

export const config = {
  port: Number(env('PORT', '8000')),
  nodeEnv: env('NODE_ENV', 'development'),
  dbConnect,
  jwt: {
    secret: jwtSecret,
    issuer: env('JWT_ISSUER', 'VimpactCareApi'),
    audience: env('JWT_AUDIENCE', 'VimpactCareApi.Client'),
    expiryMinutes: Number(env('JWT_EXPIRY_MINUTES', '720')),
  },
  photo: {
    provider: photoProvider,
    storagePath: resolvedPhotoPath,
    urlPrefix,
    azureConnectionString,
    azureContainer: env('AZURE_STORAGE_CONTAINER', 'gatepass'),
  },
  googleVisionApiKey: env('GOOGLE_VISION_API_KEY', ''),
  corsOrigin: env('CORS_ORIGIN', '*'),
  projectRoot,
};
