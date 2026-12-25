import { execute, queryFirst } from "../db/index.js";
import {
  MSG_INCORRECT_PIN,
  MSG_MOBILE_NOT_FOUND,
  UNAUTHORIZED,
} from "../utils/constants.js";
import { hashSecret, isOldHash, secretMatches } from "../utils/crypto.js";
import { refused, succeeded } from "../utils/response.js";
import { signToken } from "../utils/token.js";
import { claimTry, clearTries, LOCKED_MESSAGE } from "./signInLimit.js";

export const MSG_NO_PIN = "Ask the office to set your PIN.";

/** The guard who may sign in with this mobile, or the reply that says why not. */
async function signInGuard(mobile) {
  const guard = await queryFirst(
    `SELECT UserId AS GuardId, Name, Mobile, Role, GateName, PinHash, IsActive
     FROM dbo.MstUser
     WHERE Mobile = @Mobile AND Role = 'Guard'`,
    { Mobile: mobile },
  );
  const why =
    !guard ? MSG_MOBILE_NOT_FOUND
    : Number(guard.IsActive) === 0 ? "This account has been deactivated."
    : !guard.PinHash ? MSG_NO_PIN
    : null;
  return why ? { reply: refused(why, UNAUTHORIZED) } : { guard };
}

export async function validateMobileAction(mobile) {
  const { guard, reply } = await signInGuard(mobile);
  if (reply) return reply;
  return succeeded({
    guardId: guard.GuardId,
    name: guard.Name,
    gateName: guard.GateName,
    // Phones with an older app copy read this to choose VerifyPin.
    hasPin: true,
  });
}

export async function verifyPinAction(mobile, pin) {
  const { guard, reply } = await signInGuard(mobile);
  if (reply) return reply;
  if (!(await claimTry(guard.GuardId)))
    return refused(LOCKED_MESSAGE, UNAUTHORIZED);
  if (!(await secretMatches(guard.PinHash, mobile, pin)))
    return refused(MSG_INCORRECT_PIN, UNAUTHORIZED);
  await clearTries(guard.GuardId);
  if (isOldHash(guard.PinHash))
    await execute(
      "UPDATE dbo.MstUser SET PinHash = @New WHERE UserId = @UserId AND PinHash = @Old",
      {
        UserId: guard.GuardId,
        New: await hashSecret(mobile, pin),
        Old: guard.PinHash,
      },
    );

  return succeeded({
    token: signToken({
      userId: guard.GuardId,
      name: guard.Name,
      mobile: guard.Mobile,
      gateName: guard.GateName,
      role: guard.Role,
    }),
    guardId: guard.GuardId,
    name: guard.Name,
    gateName: guard.GateName,
  });
}
