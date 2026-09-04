import { BlobServiceClient } from '@azure/storage-blob';
import { config } from '../../config/index.js';

/**
 * Azure Blob photo storage.
 * Blob keys mirror URL paths (gatepass/{no}/{file}); GET /gatepass/** streams them back.
 */
export function createAzureStorage() {
  const conn = config.photo.azureConnectionString;
  if (!conn) {
    throw new Error(
      'AZURE_STORAGE_CONNECTION_STRING is required when PHOTO_STORAGE_PROVIDER=azure.',
    );
  }

  const service = BlobServiceClient.fromConnectionString(conn);
  const container = service.getContainerClient(config.photo.azureContainer);
  const prefix = config.photo.urlPrefix;

  function blobNameFromRelative(relativePath) {
    return String(relativePath || '')
      .replace(/^\/+/, '')
      .replace(/\\/g, '/');
  }

  let containerReady = null;
  async function ensureContainer() {
    if (!containerReady) {
      containerReady = container.createIfNotExists().then(() => undefined);
    }
    await containerReady;
  }

  return {
    name: 'azure',
    async writePhoto(gatePassNo, fileName, bytes) {
      await ensureContainer();
      const relativePath = `/${prefix}/${gatePassNo}/${fileName}`;
      const blob = container.getBlockBlobClient(blobNameFromRelative(relativePath));
      await blob.uploadData(Buffer.from(bytes), {
        blobHTTPHeaders: { blobContentType: contentTypeFor(fileName) },
      });
      return relativePath;
    },
    async readByRelativePath(relativePath) {
      const blob = container.getBlockBlobClient(blobNameFromRelative(relativePath));
      const download = await blob.download(0);
      const chunks = [];
      for await (const chunk of download.readableStreamBody) {
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
    async deleteByRelativePath(relativePath) {
      const blob = container.getBlockBlobClient(blobNameFromRelative(relativePath));
      await blob.deleteIfExists();
    },
    async exists(relativePath) {
      const blob = container.getBlockBlobClient(blobNameFromRelative(relativePath));
      return blob.exists();
    },
  };
}

function contentTypeFor(fileName) {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const map = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    pdf: 'application/pdf',
  };
  return map[ext] || 'application/octet-stream';
}
