import { isS3Configured, requireS3Config } from "../../config/index.js";
import { createS3Storage } from "./s3.js";

let storage = null;

export { isS3Configured };

/**
 * Lazy S3 client. Call only on photo read/write/presign paths.
 * Throws if AWS_* env is missing — list endpoints should use tryGetStorage() instead.
 */
export function getStorage() {
  requireS3Config();
  if (storage) return storage;
  const base = createS3Storage();
  storage = {
    ...base,
    async readByRelativePath(path) {
      if (/^https?:\/\//i.test(String(path || ""))) {
        const res = await fetch(path);
        if (!res.ok) {
          throw Object.assign(new Error("Not found"), { code: "ENOENT" });
        }
        return Buffer.from(await res.arrayBuffer());
      }
      return base.readByRelativePath(path);
    },
  };
  return storage;
}

/** Returns storage when AWS is configured; otherwise null (keep DB relative paths). */
export function tryGetStorage() {
  if (!isS3Configured()) return null;
  try {
    return getStorage();
  } catch {
    return null;
  }
}
