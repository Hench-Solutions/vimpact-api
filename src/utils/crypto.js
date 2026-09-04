import crypto from 'node:crypto';

/**
 * Matches .NET Convert.ToHexString(SHA256(...)) — uppercase hex.
 * PIN: `${mobile}:${pin}`  Password: `${username}:${password}`
 */
export function sha256HexUpper(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex').toUpperCase();
}

export function hashPin(mobile, pin) {
  return sha256HexUpper(`${mobile}:${pin}`);
}

export function hashPassword(username, password) {
  return sha256HexUpper(`${username}:${password}`);
}
