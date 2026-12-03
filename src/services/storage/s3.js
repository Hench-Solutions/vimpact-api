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

const DUMP_KEY = /^dumps\/[a-z]+\/[0-9a-f-]{36}\.(xlsx|xls)$/;

/** encodeURIComponent leaves ' ( ) * as they are; a header value cannot. */
const encodeRfc5987 = (text) =>
  encodeURIComponent(text).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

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

  // Uploaded data files have their own keys and functions, so the photo route,
  // which only accepts the photo prefix, can never serve one.
  function dumpKey(path) {
    if (!DUMP_KEY.test(String(path)))
      throw Object.assign(new Error("Invalid data file path"), {
        code: "ENOENT",
      });
    return path;
  }

  return {
    name: "s3",
    /** A link the browser uploads one file to; it must send this Content-Type. */
    async dumpUploadUrl(path, contentType, expiresInSeconds = 300) {
      return getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: dumpKey(path),
          ContentType: contentType,
        }),
        { expiresIn: expiresInSeconds },
      );
    },
    /** The stored size in bytes, or null if the file is not there. */
    async dumpSize(path) {
      try {
        const head = await client.send(
          new HeadObjectCommand({ Bucket: bucket, Key: dumpKey(path) }),
        );
        return head.ContentLength;
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
    async dumpRead(path) {
      const out = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: dumpKey(path) }),
      );
      return streamToBuffer(out.Body);
    },
    /** A short-lived link that saves the file under its original name. */
    async dumpDownloadUrl(path, fileName, expiresInSeconds = 300) {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: dumpKey(path),
          ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeRfc5987(fileName)}`,
        }),
        { expiresIn: expiresInSeconds },
      );
    },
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
