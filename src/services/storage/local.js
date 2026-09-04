import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../../config/index.js';

/**
 * Local disk storage — parity with .NET wwwroot/gatepass.
 * Writes under PHOTO_STORAGE_PATH; reads via wwwroot + relative URL path.
 * On Vercel this is ephemeral; use azure in production.
 */
export function createLocalStorage() {
  const root = config.photo.storagePath;
  const prefix = config.photo.urlPrefix;
  const wwwRoot = path.dirname(root);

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
      const diskPath = path.join(wwwRoot, relativePath.replace(/^\/+/, '').replace(/\//g, path.sep));
      return fs.readFile(diskPath);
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
