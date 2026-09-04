import { config } from '../../config/index.js';
import { createLocalStorage } from './local.js';
import { createAzureStorage } from './azure.js';

let storage = null;

export function getStorage() {
  if (storage) return storage;

  if (config.photo.provider === 'azure') {
    storage = createAzureStorage();
  } else {
    // On Vercel without azure, prefer /tmp so writes succeed in the sandbox FS
    if (process.env.VERCEL && config.photo.provider === 'local') {
      console.warn(
        '[storage] PHOTO_STORAGE_PROVIDER=local on Vercel is ephemeral. Prefer azure for production photo storage.',
      );
    }
    storage = createLocalStorage();
  }
  return storage;
}

export async function initStorage() {
  const s = getStorage();
  await s.ensureReady();
  return s;
}
