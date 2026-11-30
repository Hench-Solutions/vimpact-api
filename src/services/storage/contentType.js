const BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf",
};

const startsWith = (bytes, text, at = 0) =>
  bytes.subarray(at, at + text.length).toString("latin1") === text;

/**
 * Content-Type for a photo. The first bytes win over the name, because camera
 * uploads named *.jpg are sometimes PNG or WebP.
 */
export function contentTypeFor(fileName, bytes) {
  if (bytes?.length >= 12) {
    if (startsWith(bytes, "\xff\xd8\xff")) return "image/jpeg";
    if (startsWith(bytes, "\x89PNG")) return "image/png";
    if (startsWith(bytes, "GIF")) return "image/gif";
    if (startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8))
      return "image/webp";
    if (startsWith(bytes, "%PDF")) return "application/pdf";
  }
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  return BY_EXTENSION[ext] || "application/octet-stream";
}
