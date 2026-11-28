import "dotenv/config";

import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../..");

function env(key, fallback = undefined) {
  const v = process.env[key];
  if (v === undefined || v === null || v === "") return fallback;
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

const dbConnect = requireEnv("DB_CONNECT");
const jwtSecret = requireEnv("JWT_SECRET");

// Public URL prefix for photos (/gatepass/**). DB stores relative paths under this.
const urlPrefix = "gatepass";

// AWS is optional at boot — required only when reading/writing photo bytes.
const s3Bucket = env("AWS_S3_BUCKET");
const s3Region = env("AWS_REGION", env("AWS_S3_REGION"));
const s3AccessKeyId = env("AWS_ACCESS_KEY_ID");
const s3SecretAccessKey = env("AWS_SECRET_ACCESS_KEY");

export const config = {
  port: Number(env("PORT", "8000")),
  nodeEnv: env("NODE_ENV", "development"),
  dbConnect,
  jwt: {
    secret: jwtSecret,
    issuer: env("JWT_ISSUER", "VimpactCareApi"),
    audience: env("JWT_AUDIENCE", "VimpactCareApi.Client"),
    expiryMinutes: Number(env("JWT_EXPIRY_MINUTES", "720")),
  },
  photo: {
    urlPrefix,
    s3Bucket: s3Bucket || null,
    s3Region: s3Region || null,
    s3AccessKeyId: s3AccessKeyId || null,
    s3SecretAccessKey: s3SecretAccessKey || null,
  },
  googleVisionApiKey: env("GOOGLE_VISION_API_KEY", ""),
  corsOrigin: env("CORS_ORIGIN", "*"),
  projectRoot,
};

/** True when all four AWS_* vars needed for S3 photo I/O are present. */
export function isS3Configured() {
  const p = config.photo;
  return !!(p.s3Bucket && p.s3Region && p.s3AccessKeyId && p.s3SecretAccessKey);
}

/** Throws a clear error if photo storage env is incomplete (call only on photo I/O paths). */
export function requireS3Config() {
  if (isS3Configured()) return;
  const missing = [];
  if (!config.photo.s3Bucket) missing.push("AWS_S3_BUCKET");
  if (!config.photo.s3Region) missing.push("AWS_REGION (or AWS_S3_REGION)");
  if (!config.photo.s3AccessKeyId) missing.push("AWS_ACCESS_KEY_ID");
  if (!config.photo.s3SecretAccessKey) missing.push("AWS_SECRET_ACCESS_KEY");
  throw new Error(
    `Photo storage is not configured. Missing env: ${missing.join(", ")}. Listing gate passes does not need S3; set these for upload/serve photos.`,
  );
}
