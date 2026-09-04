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

const photoStoragePath = env('PHOTO_STORAGE_PATH', 'wwwroot/gatepass');
const resolvedPhotoPath = path.isAbsolute(photoStoragePath)
  ? photoStoragePath
  : path.resolve(projectRoot, photoStoragePath);

/** URL prefix under which photos are served, e.g. "gatepass" from wwwroot/gatepass */
const urlPrefix = photoStoragePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() || 'gatepass';

const photoProvider = env('PHOTO_STORAGE_PROVIDER', 'local').toLowerCase();
if (!['local', 'azure'].includes(photoProvider)) {
  throw new Error(`PHOTO_STORAGE_PROVIDER must be "local" or "azure" (got "${photoProvider}").`);
}
if (photoProvider === 'azure' && !env('AZURE_STORAGE_CONNECTION_STRING')) {
  throw new Error('AZURE_STORAGE_CONNECTION_STRING is required when PHOTO_STORAGE_PROVIDER=azure.');
}

/**
 * Documented env vars (parity with .NET AppSettings / ConnectionStrings / launchSettings).
 * Node-only extras: PHOTO_STORAGE_PROVIDER, AZURE_*, PORT, NODE_ENV, CORS_ORIGIN.
 */
export const config = {
  port: Number(env('PORT', '5035')),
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
    azureConnectionString: env('AZURE_STORAGE_CONNECTION_STRING', ''),
    azureContainer: env('AZURE_STORAGE_CONTAINER', 'gatepass'),
  },
  googleVisionApiKey: env('GOOGLE_VISION_API_KEY', ''),
  corsOrigin: env('CORS_ORIGIN', '*'),
  projectRoot,
};
