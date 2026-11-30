import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { config, requireS3Config } from "../../config/index.js";
import { contentTypeFor } from "./contentType.js";

/**
 * Object keys mirror DB/URL paths: gatepass/{No}/{file}
 * (same relative paths as .NET wwwroot).
 * Call only after requireS3Config() / getStorage() — not at module load.
 */
export function createS3Storage() {
  requireS3Config();
  const bucket = config.photo.s3Bucket;
  const region = config.photo.s3Region;
  const client = new S3Client({
    region,
    // Otherwise a presigned upload link carries the checksum of an empty file.
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: config.photo.s3AccessKeyId,
      secretAccessKey: config.photo.s3SecretAccessKey,
    },
  });
  const prefix = config.photo.urlPrefix;

  function keyFromPath(relativePath) {
    const segments = String(relativePath || "")
      .replace(/\\/g, "/")
      .split("/")
      .filter((p) => p && p !== "." && p !== "..");
    if (!segments.length || segments[0] !== prefix) {
      throw Object.assign(new Error("Invalid photo path"), { code: "ENOENT" });
    }
    return segments.join("/");
  }

  async function streamToBuffer(body) {
    if (!body) return Buffer.alloc(0);
    if (Buffer.isBuffer(body)) return body;
    if (typeof body.transformToByteArray === "function") {
      return Buffer.from(await body.transformToByteArray());
    }
    const chunks = [];
    for await (const chunk of body) {
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  function isNotFound(err) {
    const status = err?.$metadata?.httpStatusCode;
    const name = err?.name || err?.Code;
    return status === 404 || name === "NoSuchKey" || name === "NotFound";
  }

  return {
    name: "s3",
    async writePhoto(gatePassNo, fileName, bytes) {
      const safeNo = String(gatePassNo).replace(/[/\\]/g, "");
      const safeName = String(fileName).replace(/[/\\]/g, "");
      if (!safeNo || !safeName) {
        throw Object.assign(new Error("Invalid photo path"), {
          code: "ENOENT",
        });
      }
      const relativePath = `/${prefix}/${safeNo}/${safeName}`;
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: keyFromPath(relativePath),
          Body: Buffer.from(bytes),
          ContentType: contentTypeFor(safeName),
        }),
      );
      return relativePath;
    },
    /** True when a non-empty file is really there. */
    async exists(relativePath) {
      try {
        const head = await client.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: keyFromPath(relativePath),
          }),
        );
        return head.ContentLength > 0;
      } catch (err) {
        if (isNotFound(err)) return false;
        throw err;
      }
    },
    async readByRelativePath(relativePath) {
      try {
        const out = await client.send(
          new GetObjectCommand({
            Bucket: bucket,
            Key: keyFromPath(relativePath),
          }),
        );
        return streamToBuffer(out.Body);
      } catch (err) {
        if (isNotFound(err)) {
          throw Object.assign(new Error("Not found"), { code: "ENOENT" });
        }
        throw err;
      }
    },
    async deleteByRelativePath(relativePath) {
      try {
        await client.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: keyFromPath(relativePath),
          }),
        );
      } catch (err) {
        if (isNotFound(err)) return;
        throw err;
      }
    },
    async getUploadPresignedUrl(
      gatePassNo,
      fileName,
      contentType = "image/jpeg",
      expiresInSeconds = 900,
    ) {
      const safeNo = String(gatePassNo).replace(/[/\\]/g, "");
      const safeName = String(fileName).replace(/[/\\]/g, "");
      if (!safeNo || !safeName) {
        throw Object.assign(new Error("Invalid photo path"), {
          code: "ENOENT",
        });
      }
      const relativePath = `/${prefix}/${safeNo}/${safeName}`;
      const key = keyFromPath(relativePath);
      const command = new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType || contentTypeFor(safeName),
      });
      const uploadUrl = await getSignedUrl(client, command, {
        expiresIn: expiresInSeconds,
      });
      return {
        uploadUrl,
        key,
        relativePath,
        fileName: safeName,
      };
    },
    async getDownloadPresignedUrl(relativePath, expiresInSeconds = 86400) {
      if (!relativePath) return null;
      try {
        const key = keyFromPath(relativePath);
        const command = new GetObjectCommand({
          Bucket: bucket,
          Key: key,
        });
        return await getSignedUrl(client, command, {
          expiresIn: expiresInSeconds,
        });
      } catch {
        return relativePath;
      }
    },
  };
}
