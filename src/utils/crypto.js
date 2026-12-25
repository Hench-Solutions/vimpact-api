import crypto from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(crypto.scrypt);

// "s$" + 16 bytes of salt + 30 bytes of key: 64 characters, the width of the columns.
const PREFIX = "s$";
const SALT_CHARS = 22;
const KEY_BYTES = 30;

const derive = (text, salt) => scrypt(text, salt, KEY_BYTES);

/** A slow, salted hash of "owner:secret". The owner is the username or the mobile. */
export async function hashSecret(owner, secret) {
  const salt = crypto.randomBytes(16).toString("base64url");
  const key = await derive(`${owner}:${secret}`, salt);
  return `${PREFIX}${salt}${key.toString("base64url")}`;
}

/** Saved before scrypt: plain SHA-256. Replaced at the next successful sign-in. */
export const isOldHash = (stored) => !stored.startsWith(PREFIX);

export async function secretMatches(stored, owner, secret) {
  const text = `${owner}:${secret}`;
  const given =
    isOldHash(stored) ?
      Buffer.from(
        crypto.createHash("sha256").update(text).digest("hex").toUpperCase(),
      )
    : await derive(
        text,
        stored.slice(PREFIX.length, PREFIX.length + SALT_CHARS),
      );
  const saved =
    isOldHash(stored) ?
      Buffer.from(stored)
    : Buffer.from(stored.slice(PREFIX.length + SALT_CHARS), "base64url");
  return given.length === saved.length && crypto.timingSafeEqual(given, saved);
}
