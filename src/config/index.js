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

// Public URL prefix for photos (/gatepass/**). DB stores relative paths under this.
const urlPrefix = 'gatepass';

const s3Bucket = requireEnv('AWS_S3_BUCKET');
const s3Region = env('AWS_REGION', env('AWS_S3_REGION'));
if (!s3Region) {
  throw new Error(
    'Missing required env var AWS_REGION (or AWS_S3_REGION). Copy .env.example to .env and set values (see README).',
  );
}
const s3AccessKeyId = requireEnv('AWS_ACCESS_KEY_ID');
const s3SecretAccessKey = requireEnv('AWS_SECRET_ACCESS_KEY');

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
    urlPrefix,
    s3Bucket,
    s3Region,
    s3AccessKeyId,
    s3SecretAccessKey,
  },
  googleVisionApiKey: env('GOOGLE_VISION_API_KEY', ''),
  corsOrigin: env('CORS_ORIGIN', '*'),
  projectRoot,
};
