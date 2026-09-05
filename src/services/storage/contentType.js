/** Extension → Content-Type for uploads (S3 PutObject). */
export function contentTypeFor(fileName) {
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
