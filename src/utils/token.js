import jwt from "jsonwebtoken";

import { config } from "../config/index.js";
import { CLAIM_NAME, CLAIM_NAME_ID } from "./constants.js";

export function signToken({ userId, name, mobile, gateName, role }) {
  const payload = {
    [CLAIM_NAME_ID]: String(userId),
    [CLAIM_NAME]: name,
    Mobile: mobile,
    Gate: gateName,
    Role: String(role || "").toUpperCase(),
  };

  return jwt.sign(payload, config.jwt.secret, {
    algorithm: "HS256",
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    expiresIn: `${config.jwt.expiryMinutes}m`,
  });
}
