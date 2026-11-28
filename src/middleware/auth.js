import jwt from "jsonwebtoken";

import { config } from "../config/index.js";
import { isUserActive } from "../services/usersService.js";
import {
  CLAIM_NAME,
  CLAIM_NAME_ID,
  MSG_ACCOUNT_DEACTIVATED,
  MSG_SESSION_EXPIRED,
  MSG_UNAUTHORIZED,
  UNAUTHORIZED,
} from "../utils/constants.js";
import { fail } from "../utils/response.js";

export function requireAuth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
  }

  try {
    const payload = jwt.verify(match[1], config.jwt.secret, {
      algorithms: ["HS256"],
      issuer: config.jwt.issuer,
      audience: config.jwt.audience,
    });

    const guardId = payload[CLAIM_NAME_ID] ?? payload.sub ?? payload.guardId;
    if (guardId == null) {
      return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
    }

    req.user = {
      guardId: Number(guardId),
      name: payload[CLAIM_NAME] ?? payload.name,
      mobile: payload.Mobile,
      gate: payload.Gate,
      role: payload.Role,
      raw: payload,
    };
  } catch (err) {
    if (err?.name === "TokenExpiredError") {
      return fail(res, UNAUTHORIZED, MSG_SESSION_EXPIRED);
    }
    return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
  }

  // A valid token isn't enough: the user may have been deactivated since it was issued.
  return isUserActive(req.user.guardId)
    .then((active) =>
      active ? next() : fail(res, UNAUTHORIZED, MSG_ACCOUNT_DEACTIVATED),
    )
    .catch(next);
}
