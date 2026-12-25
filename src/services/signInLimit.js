// Wrong tries are counted per account: five lock it for 15 minutes.
import { execute } from "../db/index.js";

const MAX_TRIES = 5;
const LOCK_MINUTES = 15;

export const LOCKED_MESSAGE = `Too many wrong tries. Try again in ${LOCK_MINUTES} minutes.`;

/**
 * Counts this try before the secret is checked, in one statement, so guesses sent
 * together cannot slip past the limit. False while the account is locked. The
 * count is cleared only by a success or by the office.
 */
export async function claimTry(userId) {
  const changed = await execute(
    `UPDATE dbo.MstUser
     SET FailedLogins = FailedLogins + 1,
         LockedUntil = CASE WHEN FailedLogins + 1 >= @MaxTries
           THEN DATEADD(minute, @Minutes, GETDATE()) END
     WHERE UserId = @UserId AND (LockedUntil IS NULL OR LockedUntil <= GETDATE())`,
    { UserId: userId, MaxTries: MAX_TRIES, Minutes: LOCK_MINUTES },
  );
  return changed > 0;
}

export async function clearTries(userId) {
  await execute(
    "UPDATE dbo.MstUser SET FailedLogins = 0, LockedUntil = NULL WHERE UserId = @UserId",
    { UserId: userId },
  );
}
