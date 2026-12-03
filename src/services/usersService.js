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
import { hashPassword } from "../utils/crypto.js";
import { listed, refused, succeeded } from "../utils/response.js";
import { signToken } from "../utils/token.js";
import { getAccess, toClientAccess } from "./accessService.js";
import { getRole, isSuperAdmin } from "./roleService.js";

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

  const passwordHash = hashPassword(
    normalizedUsername(body, role) ?? body.Username,
    body.Password,
  );
  const insert = () =>
    executeScalar(
      `INSERT INTO dbo.MstUser (Name, Mobile, Role, GateName, Designation, Email, Username, PasswordHash, IsActive, CreatedAt)
     OUTPUT INSERTED.UserId
     VALUES (@Name, @Mobile, @Role, @GateName, @Designation, @Email, @Username, @PasswordHash, 1, GETDATE());`,
      {
        Name: String(body.Name).trim(),
        Mobile: String(body.Mobile).trim(),
        Role: body.Role,
        GateName: body.GateName?.trim() ?? null,
        Designation: body.Designation?.trim() ?? null,
        Email: body.Email?.trim() ?? null,
        Username: normalizedUsername(body, role),
        PasswordHash: passwordHash,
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
  if (body.UserId == null) {
    return refused("UserId is required for Update.");
  }

  const role = await getRole(body.Role);
  const error = await validateFields(body, role, body.UserId);
  if (error) {
    return refused(error);
  }
  const loginError =
    (await validateLoginFields(body, role, body.UserId, false)) ??
    (await passwordNeededForRename(body, role));
  if (loginError) {
    return refused(loginError);
  }

  const passwordHash =
    !body.Password || !String(body.Password).trim() ?
      null
    : hashPassword(
        normalizedUsername(body, role) ?? body.Username,
        body.Password,
      );

  // Only a move away from Admin can take the last one.
  const save = role.key === ADMIN_ROLE ? execute : writeKeepingAnAdmin;
  const update = () =>
    save(
      `UPDATE dbo.MstUser
     -- The PIN hash includes the mobile, so a new mobile needs a new PIN.
     SET PinHash = CASE WHEN Mobile = @Mobile THEN PinHash ELSE NULL END,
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
        PasswordHash: passwordHash,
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

/** Clear a guard's PIN; the guard sets a new one at the next sign-in. */
export async function resetPin(body) {
  const userId = Number(body.UserId);
  const rows =
    Number.isInteger(userId) && userId > 0 ?
      await execute(
        `UPDATE dbo.MstUser SET PinHash = NULL
         WHERE UserId = @UserId
           AND Role IN (SELECT RoleKey FROM dbo.MstRole WHERE AppType = @AppType)`,
        { UserId: userId, AppType: GUARD_APP },
      )
    : 0;
  return rows > 0 ? succeeded(null, MSG_SAVED) : refused("Guard not found.");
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
    `SELECT UserId, Name, Mobile, Role, Email, GateName, Designation, PasswordHash, IsActive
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
  if (String(user.PasswordHash) !== hashPassword(username, password)) {
    return refused("Invalid username or password.", UNAUTHORIZED);
  }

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
