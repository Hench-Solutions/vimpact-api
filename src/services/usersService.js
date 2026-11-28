import { execute, executeScalar, query, queryFirst } from "../db/index.js";
import {
  BUSINESS_ERROR,
  MSG_NO_RECORDS,
  MSG_SAVED,
  MSG_SUCCESS,
  NO_RECORDS,
  SUCCESS,
  UNAUTHORIZED,
  VALIDATION_ERROR,
} from "../utils/constants.js";
import { hashPassword } from "../utils/crypto.js";

const VALID_ROLES = ["Admin", "OfficeStaff", "Despatch", "Guard"];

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

async function validateFields(body, excludingUserId) {
  if (!body.Name || !String(body.Name).trim()) return "Name is required.";
  const mobile = String(body.Mobile || "").trim();
  if (!mobile || mobile.length !== 10)
    return "A valid 10-digit mobile number is required.";
  if (!VALID_ROLES.includes(body.Role))
    return `Role must be one of: ${VALID_ROLES.join(", ")}.`;
  if ((await mobileExists(mobile, excludingUserId)) > 0) {
    return "This mobile number is already registered to another user.";
  }
  return null;
}

async function validateLoginFields(body, excludingUserId, passwordRequired) {
  if (body.Role === "Guard") return null;
  if (!body.Username || !String(body.Username).trim())
    return "Username is required for this role.";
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

function normalizedUsername(body) {
  return body.Role === "Guard" ? null : (body.Username?.trim() ?? null);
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

/** All users, active first; inactive ones are included so they can be re-activated. */
export async function listUsers() {
  const result = await query(`
    SELECT UserId, Name, Mobile, Role, GateName, Designation, Email, Username, IsActive, CreatedAt
    FROM dbo.MstUser
    ORDER BY IsActive DESC, CreatedAt DESC`);
  const items = (result.recordset || []).map(mapUserListItem);
  return {
    errorObj: [
      items.length === 0 ?
        { errorCode: NO_RECORDS, errorMessage: MSG_NO_RECORDS }
      : { errorCode: SUCCESS, errorMessage: MSG_SUCCESS },
    ],
    responseObj: items,
  };
}

export async function addUser(body) {
  const error = await validateFields(body, null);
  if (error) {
    return {
      errorObj: [{ errorCode: VALIDATION_ERROR, errorMessage: error }],
      responseObj: null,
    };
  }
  const loginError = await validateLoginFields(body, null, true);
  if (loginError) {
    return {
      errorObj: [{ errorCode: VALIDATION_ERROR, errorMessage: loginError }],
      responseObj: null,
    };
  }

  const passwordHash = hashPassword(body.Username, body.Password);
  const userId = await executeScalar(
    `INSERT INTO dbo.MstUser (Name, Mobile, Role, GateName, Designation, Email, Username, PasswordHash, IsActive, CreatedAt)
     OUTPUT INSERTED.UserId
     VALUES (@Name, @Mobile, @Role, @GateName, @Designation, @Email, @Username, @PasswordHash, 1, GETDATE());`,
    {
      Name: String(body.Name).trim(),
      Mobile: String(body.Mobile).trim(),
      Role: body.Role,
      GateName: body.GateName ?? null,
      Designation: body.Designation ?? null,
      Email: body.Email?.trim() ?? null,
      Username: normalizedUsername(body),
      PasswordHash: passwordHash,
    },
  );

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SAVED }],
    responseObj: { userId },
  };
}

export async function updateUser(body) {
  if (body.UserId == null) {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "UserId is required for Update.",
        },
      ],
      responseObj: null,
    };
  }

  const error = await validateFields(body, body.UserId);
  if (error) {
    return {
      errorObj: [{ errorCode: BUSINESS_ERROR, errorMessage: error }],
      responseObj: null,
    };
  }
  const loginError = await validateLoginFields(body, body.UserId, false);
  if (loginError) {
    return {
      errorObj: [{ errorCode: BUSINESS_ERROR, errorMessage: loginError }],
      responseObj: null,
    };
  }

  const passwordHash =
    !body.Password || !String(body.Password).trim() ?
      null
    : hashPassword(body.Username, body.Password);

  const rows = await execute(
    `UPDATE dbo.MstUser
     SET Name = @Name, Mobile = @Mobile, Role = @Role, GateName = @GateName,
         Designation = @Designation, Email = @Email, Username = @Username,
         PasswordHash = COALESCE(@PasswordHash, PasswordHash)
     WHERE UserId = @UserId`,
    {
      UserId: body.UserId,
      Name: String(body.Name).trim(),
      Mobile: String(body.Mobile).trim(),
      Role: body.Role,
      GateName: body.GateName ?? null,
      Designation: body.Designation ?? null,
      Email: body.Email?.trim() ?? null,
      Username: normalizedUsername(body),
      PasswordHash: passwordHash,
    },
  );

  return {
    errorObj: [
      rows > 0 ?
        { errorCode: SUCCESS, errorMessage: MSG_SAVED }
      : { errorCode: BUSINESS_ERROR, errorMessage: "User not found." },
    ],
    responseObj: null,
  };
}

/**
 * Activate or deactivate a user. A deactivated user can't log in (office app or
 * guard PIN), and any token they already hold stops working (see requireAuth).
 * Guards: you can't deactivate yourself, nor the last active Admin.
 */
export async function setUserActive(body) {
  const fail = (errorMessage) => ({
    errorObj: [{ errorCode: BUSINESS_ERROR, errorMessage }],
    responseObj: null,
  });

  const userId = Number(body.UserId);
  if (!Number.isInteger(userId) || userId <= 0)
    return fail("UserId is required.");
  if (typeof body.IsActive !== "boolean")
    return fail("IsActive must be true or false.");

  const user = await queryFirst(
    "SELECT UserId, Name, Role, IsActive FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: userId },
  );
  if (!user) return fail("User not found.");

  if (!body.IsActive) {
    if (body.ActingUserId != null && Number(body.ActingUserId) === userId) {
      return fail("You cannot deactivate your own account.");
    }
    if (user.Role === "Admin" && Number(user.IsActive) === 1) {
      const row = await queryFirst(
        `SELECT COUNT(*) AS Cnt FROM dbo.MstUser WHERE Role = 'Admin' AND IsActive = 1 AND UserId <> @UserId`,
        { UserId: userId },
      );
      if (Number(row?.Cnt || 0) === 0)
        return fail("This is the last active Admin and cannot be deactivated.");
    }
  }

  await execute(
    "UPDATE dbo.MstUser SET IsActive = @IsActive WHERE UserId = @UserId",
    {
      UserId: userId,
      IsActive: body.IsActive ? 1 : 0,
    },
  );

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SAVED }],
    responseObj: { userId, isActive: body.IsActive },
  };
}

/** True when the user exists and is active — used to reject tokens of deactivated users. */
export async function isUserActive(userId) {
  const row = await queryFirst(
    "SELECT IsActive FROM dbo.MstUser WHERE UserId = @UserId",
    { UserId: userId },
  );
  return !!row && Number(row.IsActive) === 1;
}

export async function loginUser(username, password) {
  if (!username?.trim() || !password?.trim()) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage: "Username and password are required.",
        },
      ],
      responseObj: null,
    };
  }

  const user = await queryFirst(
    `SELECT UserId, Name, Role, Email, GateName, Designation, PasswordHash, IsActive
     FROM dbo.MstUser
     WHERE Username = @Username AND Role <> 'Guard'`,
    { Username: username.trim() },
  );

  if (!user || Number(user.IsActive) === 0) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage: "Invalid username or password.",
        },
      ],
      responseObj: null,
    };
  }
  if (!user.PasswordHash) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage:
            "This account has no password set yet. Ask an admin to set one.",
        },
      ],
      responseObj: null,
    };
  }
  if (String(user.PasswordHash) !== hashPassword(username, password)) {
    return {
      errorObj: [
        {
          errorCode: UNAUTHORIZED,
          errorMessage: "Invalid username or password.",
        },
      ],
      responseObj: null,
    };
  }

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SUCCESS }],
    responseObj: {
      userId: user.UserId,
      name: user.Name,
      role: user.Role,
      email: user.Email,
      gateName: user.GateName,
      designation: user.Designation,
    },
  };
}
