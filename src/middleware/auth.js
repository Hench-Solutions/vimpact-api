import jwt from "jsonwebtoken";

import { config } from "../config/index.js";
import { getAccess } from "../services/accessService.js";
import {
  CLAIM_NAME_ID,
  FORBIDDEN,
  GUARD_ROLE,
  MSG_ACCOUNT_DEACTIVATED,
  MSG_FORBIDDEN,
  MSG_SESSION_EXPIRED,
  MSG_UNAUTHORIZED,
  UNAUTHORIZED,
} from "../utils/constants.js";
import { fail } from "../utils/response.js";

/** Require a valid token from an active user whose current access passes `allow`. */
export function requireAuth(allow) {
  return async (req, res, next) => {
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
    }

    let userId;
    try {
      const payload = jwt.verify(match[1], config.jwt.secret, {
        algorithms: ["HS256"],
        issuer: config.jwt.issuer,
        audience: config.jwt.audience,
      });
      userId = Number(
        payload[CLAIM_NAME_ID] ?? payload.sub ?? payload.guardId ?? NaN,
      );
    } catch (err) {
      if (err?.name === "TokenExpiredError") {
        return fail(res, UNAUTHORIZED, MSG_SESSION_EXPIRED);
      }
      return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
    }
    if (!Number.isInteger(userId)) {
      return fail(res, UNAUTHORIZED, MSG_UNAUTHORIZED);
    }

    // A valid token isn't enough: the user may have been deactivated or moved since.
    try {
      const access = await getAccess(userId);
      if (!access) return fail(res, UNAUTHORIZED, MSG_ACCOUNT_DEACTIVATED);
      if (!allow(access)) return fail(res, FORBIDDEN, MSG_FORBIDDEN);
      req.user = access;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export const hasPage = (access, pageKey) =>
  access.pages.some((page) => page.key === pageKey);

export const requirePage = (pageKey) =>
  requireAuth((access) => hasPage(access, pageKey));

export const requireGuard = requireAuth((access) => access.role === GUARD_ROLE);
