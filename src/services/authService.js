import jwt from "jsonwebtoken";

import { config } from "../config/index.js";
import { execute, queryFirst } from "../db/index.js";
import {
  BUSINESS_ERROR,
  CLAIM_NAME,
  CLAIM_NAME_ID,
  MSG_INCORRECT_PIN,
  MSG_MOBILE_NOT_FOUND,
  MSG_PIN_ALREADY_SET,
  MSG_SERVER_ERROR,
  MSG_SUCCESS,
  SUCCESS,
  UNAUTHORIZED,
} from "../utils/constants.js";
import { hashPin } from "../utils/crypto.js";

async function getByMobile(mobile) {
  const sql = `
    SELECT UserId AS GuardId, Name, Mobile, Role, GateName, PinHash, IsActive
    FROM dbo.MstUser
    WHERE Mobile = @Mobile AND Role = 'Guard'`;
  return queryFirst(sql, { Mobile: mobile });
}

async function validateMobile(mobile) {
  const guard = await getByMobile(mobile);
  if (!guard) return { guard: null, error: MSG_MOBILE_NOT_FOUND };
  if (Number(guard.IsActive) === 0)
    return { guard: null, error: "This account has been deactivated." };
  return { guard, error: null };
}

function issueToken(guard) {
  const payload = {
    [CLAIM_NAME_ID]: String(guard.GuardId),
    [CLAIM_NAME]: guard.Name,
    Mobile: guard.Mobile,
    Gate: guard.GateName,
    Role: String(guard.Role || "").toUpperCase(),
  };

  const token = jwt.sign(payload, config.jwt.secret, {
    algorithm: "HS256",
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    expiresIn: `${config.jwt.expiryMinutes}m`,
  });

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SUCCESS }],
    responseObj: {
      token,
      guardId: guard.GuardId,
      name: guard.Name,
      gateName: guard.GateName,
    },
  };
}

export async function validateMobileAction(mobile) {
  const { guard, error } = await validateMobile(mobile);
  if (!guard) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage: error || MSG_MOBILE_NOT_FOUND,
        },
      ],
      responseObj: null,
    };
  }

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SUCCESS }],
    responseObj: {
      guardId: guard.GuardId,
      name: guard.Name,
      gateName: guard.GateName,
      hasPin: !!(guard.PinHash && String(guard.PinHash).length),
    },
  };
}

export async function setPinAction(mobile, pin) {
  const { guard, error } = await validateMobile(mobile);
  if (!guard) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: error || MSG_SERVER_ERROR },
      ],
      responseObj: null,
    };
  }
  if (guard.PinHash && String(guard.PinHash).length) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: MSG_PIN_ALREADY_SET },
      ],
      responseObj: null,
    };
  }

  const rows = await execute(
    `UPDATE dbo.MstUser SET PinHash = @PinHash WHERE Mobile = @Mobile AND Role = 'Guard'`,
    { Mobile: mobile, PinHash: hashPin(mobile, pin) },
  );

  if (!rows) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: "Could not save PIN." },
      ],
      responseObj: null,
    };
  }

  const refreshed = await getByMobile(mobile);
  return issueToken(refreshed);
}

export async function verifyPinAction(mobile, pin) {
  const { guard, error } = await validateMobile(mobile);
  if (!guard) {
    return {
      errorObj: [
        { errorCode: UNAUTHORIZED, errorMessage: error || MSG_INCORRECT_PIN },
      ],
      responseObj: null,
    };
  }
  if (!guard.PinHash || !String(guard.PinHash).length) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage: "No PIN set yet - use set-pin first.",
        },
      ],
      responseObj: null,
    };
  }
  if (String(guard.PinHash) !== hashPin(mobile, pin)) {
    return {
      errorObj: [{ errorCode: UNAUTHORIZED, errorMessage: MSG_INCORRECT_PIN }],
      responseObj: null,
    };
  }

  return issueToken(guard);
}
