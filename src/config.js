import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

function env(key, fallback = '') {
  const v = process.env[key];
  return v === undefined || v === null || v === '' ? fallback : v;
}

const photoStoragePath = env('PHOTO_STORAGE_PATH', 'wwwroot/gatepass');
const resolvedPhotoPath = path.isAbsolute(photoStoragePath)
  ? photoStoragePath
  : path.resolve(projectRoot, photoStoragePath);

/** URL prefix under which photos are served, e.g. "gatepass" from wwwroot/gatepass */
const urlPrefix = photoStoragePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'gatepass';

export const config = {
  port: Number(env('PORT', '5035')),
  nodeEnv: env('NODE_ENV', 'development'),
  dbConnect: env('DB_CONNECT'),
  jwt: {
    secret: env('JWT_SECRET', 'dev-placeholder-secret-key-change-me'),
    issuer: env('JWT_ISSUER', 'VimpactCareApi'),
    audience: env('JWT_AUDIENCE', 'VimpactCareApi.Client'),
    expiryMinutes: Number(env('JWT_EXPIRY_MINUTES', '720')),
  },
  photo: {
    provider: env('PHOTO_STORAGE_PROVIDER', 'local').toLowerCase(),
    storagePath: resolvedPhotoPath,
    urlPrefix,
    azureConnectionString: env('AZURE_STORAGE_CONNECTION_STRING'),
    azureContainer: env('AZURE_STORAGE_CONTAINER', 'gatepass'),
  },
  googleVisionApiKey: env('GOOGLE_VISION_API_KEY'),
  corsOrigin: env('CORS_ORIGIN', '*'),
  projectRoot,
};
