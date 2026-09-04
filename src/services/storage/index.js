import { config } from '../../config/index.js';
import { createLocalStorage } from './local.js';
import { createAzureStorage } from './azure.js';

let storage = null;

export function getStorage() {
  if (storage) return storage;
  storage =
    config.photo.provider === 'azure' ? createAzureStorage() : createLocalStorage();
  return storage;
}
