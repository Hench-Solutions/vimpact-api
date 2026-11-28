import crypto from "node:crypto";

/** Uppercase hex SHA-256 — matches Convert.ToHexString for interchangeable PIN/password hashes. */
export function sha256HexUpper(input) {
  return crypto
    .createHash("sha256")
    .update(input, "utf8")
    .digest("hex")
    .toUpperCase();
}

export function hashPin(mobile, pin) {
  return sha256HexUpper(`${mobile}:${pin}`);
}

export function hashPassword(username, password) {
  return sha256HexUpper(`${username}:${password}`);
}
