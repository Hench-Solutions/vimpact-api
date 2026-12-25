import { execute, executeScalar, query, queryFirst } from "../db/index.js";
import {
  ADMIN_ROLE,
  GUARD_APP,
  MSG_SAVED,
  OFFICE_APP,
  SUPER_ADMIN_ROLE,
  UNAUTHORIZED,
  VALIDATION_ERROR,
} from "../utils/constants.js";
import { hashSecret, isOldHash, secretMatches } from "../utils/crypto.js";
import { listed, refused, succeeded } from "../utils/response.js";
import { signToken } from "../utils/token.js";
import { getAccess, toClientAccess } from "./accessService.js";
import { getRole, isSuperAdmin } from "./roleService.js";
import { claimTry, clearTries, LOCKED_MESSAGE } from "./signInLimit.js";

async function mobileExists(mobile, excludingUserId) {
  const row = await queryFirst(
    `SELECT COUNT(*) AS Cnt FROM dbo.MstUser
     WHERE Mobile = @Mobile AND (@ExcludingUserId IS NULL OR UserId <> @ExcludingUserId)`,
    { Mobile: mobile, ExcludingUserId: excludingUserId ?? null },
  );
  return Number(row?.Cnt || 0);
}

async function usernameExists(username, excludingUserId) {
  const row = await queryFirst(
    `SELECT COUNT(*) AS Cnt FROM dbo.MstUser
     WHERE Username = @Username AND (@ExcludingUserId IS NULL OR UserId <> @ExcludingUserId)`,
    { Username: username, ExcludingUserId: excludingUserId ?? null },
  );
  return Number(row?.Cnt || 0);
}

const LAST_ADMIN_ERROR = 50002;

/**
 * Runs a change to @UserId unless it is the only active Admin. The lock makes two
 * such changes take turns, so they cannot each count the other as still there.
 * Returns the rows changed, or null if refused. The count is read straight after
 * the change: SQL Server's own total would include the check's rows.
 */
async function writeKeepingAnAdmin(statement, params) {
  try {
    const row = await queryFirst(
      `SET XACT_ABORT ON; BEGIN TRANSACTION;
       EXEC sp_getapplock @Resource = 'vimpact:last-admin', @LockMode = 'Exclusive', @LockOwner = 'Transaction';
       IF EXISTS (SELECT 1 FROM dbo.MstUser me
         WHERE me.UserId = @UserId AND me.Role = 'Admin' AND me.IsActive = 1
           AND NOT EXISTS (SELECT 1 FROM dbo.MstUser other
             WHERE other.Role = 'Admin' AND other.IsActive = 1 AND other.UserId <> @UserId))
         THROW ${LAST_ADMIN_ERROR}, 'Last active Admin', 1;
       ${statement};
       SELECT @@ROWCOUNT AS Changed;
       COMMIT TRANSACTION;`,
      params,
    );
    return Number(row?.Changed || 0);
  } catch (err) {
    if (err.number === LAST_ADMIN_ERROR) return null;
    throw err;
  }
}

// SQL Server: a unique constraint (2627) or unique index (2601) was broken.
const DUPLICATE_ERRORS = [2627, 2601];

/**
 * A twin saved at the same moment passes the checks but not the database's unique
 * rules. `recheck` then finds the usual message.
 */
async function orDuplicate(write, recheck) {
  try {
    return { value: await write() };
  } catch (err) {
    if (!DUPLICATE_ERRORS.includes(err.number)) throw err;
    const error = await recheck();
    if (!error) throw err;
    return { error };
  }
}

// [field, name in messages, column size]
const TEXT_FIELDS = [
  ["Name", "Name", 100],
  ["GateName", "Gate", 50],
  ["Designation", "Designation", 50],
  ["Email", "Email", 100],
  ["Username", "Username", 50],
];

const isPin = (value) => /^\d{4}$/.test(String(value ?? ""));
const PIN_NEEDED = "Enter a 4-digit PIN for this guard.";

/** A guard needs a PIN when new to the job or given a new mobile. */
async function pinError(body, role, userId) {
  if (role.appType !== GUARD_APP) return null;
  if (body.Pin != null && body.Pin !== "")
    return isPin(body.Pin) ? null : PIN_NEEDED;
  if (userId == null) return PIN_NEEDED;
  const user = await queryFirst(
    "SELECT Mobile, PinHash FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: userId },
  );
  return user && (!user.PinHash || user.Mobile !== String(body.Mobile).trim()) ?
      PIN_NEEDED
    : null;
}

/** New hashes for whatever secret this save carries; null keeps the stored one. */
async function secretHashes(body, role) {
  const guard = role.appType === GUARD_APP;
  return {
    PinHash:
      guard && isPin(body.Pin) ?
        await hashSecret(String(body.Mobile).trim(), String(body.Pin))
      : null,
    PasswordHash:
      !guard && String(body.Password ?? "").trim() ?
        await hashSecret(normalizedUsername(body, role), body.Password)
      : null,
  };
}

function textError(body) {
  for (const [field, label, max] of TEXT_FIELDS) {
    const value = body[field];
    if (value == null) continue;
    if (typeof value !== "string") return `${label} must be text.`;
    if (value.trim().length > max)
      return `${label} can be at most ${max} characters.`;
  }
  return null;
}

async function validateFields(body, role, excludingUserId) {
  const error = textError(body);
  if (error) return error;
  if (!body.Name?.trim()) return "Name is required.";
  const mobile = String(body.Mobile || "").trim();
  if (!/^\d{10}$/.test(mobile))
    return "A valid 10-digit mobile number is required.";
  if (!role) return "Choose a role from the list.";
  if ((await mobileExists(mobile, excludingUserId)) > 0) {
    return "This mobile number is already registered to another user.";
  }
  return null;
}

async function validateLoginFields(
  body,
  role,
  excludingUserId,
  passwordRequired,
) {
  if (role.appType === GUARD_APP) return null;
  if (!body.Username || !String(body.Username).trim())
    return "Username is required for this role.";
  // The column is varchar, which turns other scripts into "?".
  if (!/^[\x20-\x7E\u00A0-\u00FF]+$/.test(body.Username.trim()))
    return "Use English letters, numbers or symbols for the username.";
  if (passwordRequired && (!body.Password || !String(body.Password).trim())) {
    return "Password is required for this role.";
  }
  if (
    (await usernameExists(String(body.Username).trim(), excludingUserId)) > 0
  ) {
    return "This username is already taken.";
  }
  return null;
}

/** The password hash includes the username, so a new username needs a new password. */
async function passwordNeededForRename(body, role) {
  if (role.appType === GUARD_APP || String(body.Password ?? "").trim())
    return null;
  const user = await queryFirst(
    "SELECT Username FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: body.UserId },
  );
  return user && user.Username !== String(body.Username).trim() ?
      "Enter a new password too: the password is tied to the username."
    : null;
}

function normalizedUsername(body, role) {
  return role.appType === GUARD_APP ? null : (body.Username?.trim() ?? null);
}

function mapUserListItem(row) {
  return {
    userId: row.UserId,
    name: row.Name,
    mobile: row.Mobile,
    role: row.Role,
    gateName: row.GateName,
    designation: row.Designation,
    email: row.Email,
    username: row.Username,
    isActive: !!row.IsActive,
    createdAt: row.CreatedAt,
  };
}

/**
 * All users, active first; inactive ones are included so they can be
 * re-activated. Super Admins are listed only to a Super Admin.
 */
export async function listUsers(user) {
  const result = await query(
    `SELECT UserId, Name, Mobile, Role, GateName, Designation, Email, Username, IsActive, CreatedAt
    FROM dbo.MstUser
    WHERE @SeesSuperAdmins = 1 OR Role <> @SuperAdminRole
    ORDER BY IsActive DESC, CreatedAt DESC`,
    {
      SeesSuperAdmins: isSuperAdmin(user) ? 1 : 0,
      SuperAdminRole: SUPER_ADMIN_ROLE,
    },
  );
  const items = (result.recordset || []).map(mapUserListItem);
  return listed(items);
}

/**
 * Why this person may not make this change, or null: only a Super Admin gives
 * the Super Admin role or changes a user who has it.
 */
export async function superAdminRefusal(body, user) {
  if (isSuperAdmin(user)) return null;
  if (body.Role === SUPER_ADMIN_ROLE)
    return "Only a Super Admin can give the Super Admin role.";
  const userId = Number(body.UserId);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  const target = await queryFirst(
    "SELECT Role FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: userId },
  );
  return target?.Role === SUPER_ADMIN_ROLE ?
      "Only a Super Admin can change a Super Admin."
    : null;
}

export async function addUser(body) {
  const role = await getRole(body.Role);
  const error = await validateFields(body, role, null);
  if (error) {
    return refused(error, VALIDATION_ERROR);
  }
  const loginError = await validateLoginFields(body, role, null, true);
  if (loginError) {
    return refused(loginError, VALIDATION_ERROR);
  }
  const noPin = await pinError(body, role, null);
  if (noPin) return refused(noPin, VALIDATION_ERROR);

  const hashes = await secretHashes(body, role);
  const insert = () =>
    executeScalar(
      `INSERT INTO dbo.MstUser (Name, Mobile, Role, GateName, Designation, Email, Username, PasswordHash, PinHash, IsActive, CreatedAt)
     OUTPUT INSERTED.UserId
     VALUES (@Name, @Mobile, @Role, @GateName, @Designation, @Email, @Username, @PasswordHash, @PinHash, 1, GETDATE());`,
      {
        Name: String(body.Name).trim(),
        Mobile: String(body.Mobile).trim(),
        Role: body.Role,
        GateName: body.GateName?.trim() ?? null,
        Designation: body.Designation?.trim() ?? null,
        Email: body.Email?.trim() ?? null,
        Username: normalizedUsername(body, role),
        ...hashes,
      },
    );
  const { value: userId, error: duplicate } = await orDuplicate(
    insert,
    async () =>
      (await validateFields(body, role, null)) ??
      (await validateLoginFields(body, role, null, true)),
  );
  if (duplicate) {
    return refused(duplicate, VALIDATION_ERROR);
  }

  return succeeded({ userId }, MSG_SAVED);
}

export async function updateUser(body) {
  if (!Number.isInteger(Number(body.UserId)) || Number(body.UserId) <= 0) {
    return refused("UserId is required for Update.", VALIDATION_ERROR);
  }

  const role = await getRole(body.Role);
  const error = await validateFields(body, role, body.UserId);
  if (error) {
    return refused(error, VALIDATION_ERROR);
  }
  const loginError =
    (await validateLoginFields(body, role, body.UserId, false)) ??
    (await passwordNeededForRename(body, role)) ??
    (await pinError(body, role, body.UserId));
  if (loginError) {
    return refused(loginError, VALIDATION_ERROR);
  }

  const hashes = await secretHashes(body, role);

  // Only a move away from Admin can take the last one.
  const save = role.key === ADMIN_ROLE ? execute : writeKeepingAnAdmin;
  const update = () =>
    save(
      `UPDATE dbo.MstUser
     -- The PIN hash includes the mobile, so a new mobile needs a new PIN.
     SET PinHash = COALESCE(@PinHash, CASE WHEN Mobile = @Mobile THEN PinHash END),
         -- A new PIN or password also lifts a lock.
         FailedLogins = CASE WHEN COALESCE(@PinHash, @PasswordHash) IS NULL THEN FailedLogins ELSE 0 END,
         LockedUntil = CASE WHEN COALESCE(@PinHash, @PasswordHash) IS NULL THEN LockedUntil END,
         Name = @Name, Mobile = @Mobile, Role = @Role, GateName = @GateName,
         Designation = @Designation, Email = @Email, Username = @Username,
         PasswordHash = COALESCE(@PasswordHash, PasswordHash)
     WHERE UserId = @UserId`,
      {
        UserId: body.UserId,
        Name: String(body.Name).trim(),
        Mobile: String(body.Mobile).trim(),
        Role: body.Role,
        GateName: body.GateName?.trim() ?? null,
        Designation: body.Designation?.trim() ?? null,
        Email: body.Email?.trim() ?? null,
        Username: normalizedUsername(body, role),
        ...hashes,
      },
    );
  const { value: rows, error: duplicate } = await orDuplicate(
    update,
    async () =>
      (await validateFields(body, role, body.UserId)) ??
      (await validateLoginFields(body, role, body.UserId, false)),
  );
  const refusal =
    duplicate ??
    (rows === null ?
      "This is the last active Admin and cannot be moved to another role."
    : null);
  if (refusal) {
    return refused(refusal);
  }

  return rows > 0 ? succeeded(null, MSG_SAVED) : refused("User not found.");
}

/** The office gives a guard a new PIN, which also lifts a lock. */
export async function resetPin(body) {
  if (!isPin(body.Pin)) return refused(PIN_NEEDED, VALIDATION_ERROR);
  const userId = Number(body.UserId);
  const guard =
    Number.isInteger(userId) && userId > 0 ?
      await queryFirst(
        `SELECT Mobile FROM dbo.MstUser
         WHERE UserId = @UserId
           AND Role IN (SELECT RoleKey FROM dbo.MstRole WHERE AppType = @AppType)`,
        { UserId: userId, AppType: GUARD_APP },
      )
    : null;
  if (!guard) return refused("Guard not found.");
  await execute(
    `UPDATE dbo.MstUser SET PinHash = @PinHash, FailedLogins = 0, LockedUntil = NULL
     WHERE UserId = @UserId`,
    {
      UserId: userId,
      PinHash: await hashSecret(guard.Mobile, String(body.Pin)),
    },
  );
  return succeeded(null, MSG_SAVED);
}

/**
 * Activate or deactivate a user. A deactivated user can't log in (office app or
 * guard PIN), and any token they already hold stops working (see requireAuth).
 * Guards: you can't deactivate yourself, nor the last active Admin.
 */
export async function setUserActive(body) {
  const userId = Number(body.UserId);
  if (!Number.isInteger(userId) || userId <= 0)
    return refused("UserId is required.");
  if (typeof body.IsActive !== "boolean")
    return refused("IsActive must be true or false.");

  const user = await queryFirst(
    "SELECT UserId, Name, Role, IsActive FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: userId },
  );
  if (!user) return refused("User not found.");

  if (
    !body.IsActive &&
    body.ActingUserId != null &&
    Number(body.ActingUserId) === userId
  ) {
    return refused("You cannot deactivate your own account.");
  }

  const save = body.IsActive ? execute : writeKeepingAnAdmin;
  const rows = await save(
    "UPDATE dbo.MstUser SET IsActive = @IsActive WHERE UserId = @UserId",
    {
      UserId: userId,
      IsActive: body.IsActive ? 1 : 0,
    },
  );
  if (rows === null)
    return refused("This is the last active Admin and cannot be deactivated.");

  return succeeded({ userId, isActive: body.IsActive }, MSG_SAVED);
}

export async function loginUser(username, password) {
  const isFilled = (value) => typeof value === "string" && !!value.trim();
  if (!isFilled(username) || !isFilled(password)) {
    return refused("Username and password are required.", UNAUTHORIZED);
  }

  const user = await queryFirst(
    `SELECT UserId, Name, Mobile, Role, Email, GateName, Designation, Username, PasswordHash, IsActive
     FROM dbo.MstUser
     WHERE Username = @Username
       AND Role IN (SELECT RoleKey FROM dbo.MstRole WHERE AppType = @AppType)`,
    { Username: username.trim(), AppType: OFFICE_APP },
  );

  if (!user || Number(user.IsActive) === 0) {
    return refused("Invalid username or password.", UNAUTHORIZED);
  }
  if (!user.PasswordHash) {
    return refused(
      "This account has no password set yet. Ask an admin to set one.",
      UNAUTHORIZED,
    );
  }
  if (!(await claimTry(user.UserId)))
    return refused(LOCKED_MESSAGE, UNAUTHORIZED);
  // The saved spelling: the lookup ignores capitals, the hash does not.
  if (!(await secretMatches(user.PasswordHash, user.Username, password)))
    return refused("Invalid username or password.", UNAUTHORIZED);
  await clearTries(user.UserId);
  if (isOldHash(user.PasswordHash))
    await execute(
      "UPDATE dbo.MstUser SET PasswordHash = @New WHERE UserId = @UserId AND PasswordHash = @Old",
      {
        UserId: user.UserId,
        New: await hashSecret(user.Username, password),
        Old: user.PasswordHash,
      },
    );

  const access = await getAccess(user.UserId);
  return succeeded({
    token: signToken({
      userId: user.UserId,
      name: user.Name,
      mobile: user.Mobile,
      gateName: user.GateName,
      role: user.Role,
    }),
    ...toClientAccess(access),
    email: user.Email,
    gateName: user.GateName,
    designation: user.Designation,
  });
}
