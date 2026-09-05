import { createS3Storage } from './s3.js';

let storage = null;

/** Absolute http(s) URLs (e.g. public S3) are fetched; relative paths use S3. */
export function getStorage() {
  if (storage) return storage;
  const base = createS3Storage();
  storage = {
    ...base,
    async readByRelativePath(path) {
      if (/^https?:\/\//i.test(String(path || ''))) {
        const res = await fetch(path);
        if (!res.ok) {
          throw Object.assign(new Error('Not found'), { code: 'ENOENT' });
        }
        return Buffer.from(await res.arrayBuffer());
      }
      return base.readByRelativePath(path);
    },
  };
  return storage;
}
