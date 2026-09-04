import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config/index.js';

/** Local disk under PHOTO_STORAGE_PATH (default `.data/gatepass`, created on demand). */
export function createLocalStorage() {
  const root = config.photo.storagePath;
  const prefix = config.photo.urlPrefix;
  // /gatepass/... URL → {dirname(root)}/gatepass/...
  const storageParent = path.dirname(root);

  return {
    name: 'local',
    async ensureReady() {
      await fs.mkdir(root, { recursive: true });
    },
    async writePhoto(gatePassNo, fileName, bytes) {
      const folder = path.join(root, gatePassNo);
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, fileName), bytes);
      return `/${prefix}/${gatePassNo}/${fileName}`;
    },
    async readByRelativePath(relativePath) {
      const diskPath = path.join(
        storageParent,
        relativePath.replace(/^\/+/, '').replace(/\//g, path.sep),
      );
      return fs.readFile(diskPath);
    },
    async deleteByRelativePath(relativePath) {
      const diskPath = path.join(
        storageParent,
        relativePath.replace(/^\/+/, '').replace(/\//g, path.sep),
      );
      try {
        await fs.unlink(diskPath);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
      }
    },
    async exists(relativePath) {
      try {
        await this.readByRelativePath(relativePath);
        return true;
      } catch {
        return false;
      }
    },
  };
}
