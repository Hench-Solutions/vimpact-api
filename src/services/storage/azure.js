import { BlobServiceClient } from '@azure/storage-blob';
import { config } from '../../config/index.js';

/**
 * Azure Blob storage for Vercel (persistent). Blob key mirrors relative URL path
 * without leading slash, e.g. gatepass/040926001/1.jpg so serving stays compatible.
 */
export function createAzureStorage() {
  const conn = config.photo.azureConnectionString;
  if (!conn) {
    throw new Error('AZURE_STORAGE_CONNECTION_STRING is required when PHOTO_STORAGE_PROVIDER=azure');
  }

  const service = BlobServiceClient.fromConnectionString(conn);
  const container = service.getContainerClient(config.photo.azureContainer);
  const prefix = config.photo.urlPrefix;

  function blobNameFromRelative(relativePath) {
    return relativePath.replace(/^\/+/, '');
  }

  return {
    name: 'azure',
    async ensureReady() {
      await container.createIfNotExists({ access: 'blob' });
    },
    async writePhoto(gatePassNo, fileName, bytes) {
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
