import { isS3Configured, requireS3Config } from "../../config/index.js";
import { createS3Storage } from "./s3.js";

let storage = null;

/**
 * Lazy S3 client. Call only on photo read/write/presign paths.
 * Throws if AWS_* env is missing — list endpoints should use tryGetStorage() instead.
 */
export function getStorage() {
  requireS3Config();
  storage ??= createS3Storage();
  return storage;
}

/** Returns storage when AWS is configured; otherwise null (keep DB relative paths). */
export const tryGetStorage = () => (isS3Configured() ? getStorage() : null);
