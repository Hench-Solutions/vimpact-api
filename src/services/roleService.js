import { execute, query, queryFirst } from "../db/index.js";
import {
  MSG_DELETED,
  MSG_SAVED,
  OFFICE_APP,
  VALIDATION_ERROR,
} from "../utils/constants.js";
import { refused, succeeded } from "../utils/response.js";

const MAX_NAME = 50;
const MAX_KEY = 20;
const NAME_TAKEN = "A role with this name already exists.";
const NAME_TAKEN_ERROR = 50001;
const KEY_TAKEN_ERROR = 2627; // SQL Server: primary key already used
const KEY_ATTEMPTS = 5;
// Another role (not @OwnKey) already has @Name.
const SAME_NAME = `LOWER(DisplayName) = LOWER(@Name) AND (@OwnKey IS NULL OR RoleKey <> @OwnKey)`;

const invalid = (errorMessage) => refused(errorMessage, VALIDATION_ERROR);

/** The role stored under exactly this key, or null. */
export async function getRole(key) {
  const row = await queryFirst(
    "SELECT RoleKey, DisplayName, AppType, IsSystem FROM dbo.MstRole WHERE RoleKey = @RoleKey",
    { RoleKey: String(key ?? "") },
  );
  // The database compares keys ignoring case; the app needs the exact value.
  if (!row || row.RoleKey !== key) return null;
  return {
    key: row.RoleKey,
    name: row.DisplayName,
    appType: row.AppType,
    isSystem: !!row.IsSystem,
  };
}

export async function listRoles() {
  const roles = await query(
    `SELECT r.RoleKey, r.DisplayName, r.AppType, r.IsSystem,
       (SELECT COUNT(*) FROM dbo.MstUser u WHERE u.Role = r.RoleKey) AS UserCount
     FROM dbo.MstRole r
     ORDER BY r.IsSystem DESC, r.DisplayName`,
  );
  const map = await query("SELECT RoleKey, PageKey FROM dbo.MapRolePage");
  return succeeded(
    (roles.recordset || []).map((row) => ({
      key: row.RoleKey,
      name: row.DisplayName,
      appType: row.AppType,
      isSystem: !!row.IsSystem,
      userCount: Number(row.UserCount),
      pageKeys: (map.recordset || [])
        .filter((m) => m.RoleKey === row.RoleKey)
        .map((m) => m.PageKey),
    })),
  );
}

async function allPages() {
  const result = await query(
    `SELECT PageKey, SectionTitle, Title, IsAdminOnly, IsComingSoon
     FROM dbo.MstPage ORDER BY SortOrder`,
  );
  return (result.recordset || []).map((row) => ({
    key: row.PageKey,
    section: row.SectionTitle,
    title: row.Title,
    adminOnly: !!row.IsAdminOnly,
    comingSoon: !!row.IsComingSoon,
  }));
}

export async function listPages() {
  return succeeded(await allPages());
}

async function checkName(name, ownKey = null) {
  if (typeof name !== "string" || !name.trim()) return "Role name is required.";
  if (name.trim().length > MAX_NAME)
    return `Role name can be at most ${MAX_NAME} characters.`;
  const row = await queryFirst(
    `SELECT COUNT(*) AS Cnt FROM dbo.MstRole WHERE ${SAME_NAME}`,
    { Name: name.trim(), OwnKey: ownKey },
  );
  return Number(row?.Cnt || 0) > 0 ? NAME_TAKEN : null;
}

/** Page keys that may be given to a role, or an error message. */
async function checkPageKeys(pageKeys) {
  if (!Array.isArray(pageKeys)) return { error: "PageKeys must be a list." };
  const allowed = new Set(
    (await allPages()).filter((p) => !p.adminOnly).map((p) => p.key),
  );
  if (!pageKeys.every((key) => allowed.has(key)))
    return { error: "One of the pages cannot be given to this role." };
  return { keys: [...new Set(pageKeys)] };
}

/** INSERT for a role's pages, with one parameter per key. */
function insertPages(keys) {
  if (!keys.length) return { sql: "", params: {} };
  return {
    sql: `INSERT INTO dbo.MapRolePage (RoleKey, PageKey) VALUES ${keys
      .map((_, i) => `(@RoleKey, @Page${i})`)
      .join(", ")};`,
    params: Object.fromEntries(keys.map((key, i) => [`Page${i}`, key])),
  };
}

// One batch in a transaction, so a failure never leaves a role half saved.
const inTransaction = (...statements) =>
  `SET XACT_ABORT ON; BEGIN TRANSACTION; ${statements.join(" ")} COMMIT TRANSACTION;`;

/**
 * Saves a role unless its name is taken. checkName alone cannot stop two saves
 * arriving together, so the name is checked again with the table locked until
 * the transaction ends. Returns false if the name was taken.
 */
async function saveUnlessNameTaken(statements, params) {
  try {
    await execute(
      inTransaction(
        `IF EXISTS (SELECT 1 FROM dbo.MstRole WITH (UPDLOCK, HOLDLOCK) WHERE ${SAME_NAME})
         THROW ${NAME_TAKEN_ERROR}, 'Role name taken', 1;`,
        ...statements,
      ),
      params,
    );
    return true;
  } catch (err) {
    if (err.number === NAME_TAKEN_ERROR) return false;
    throw err;
  }
}

/** A short key for MstUser.Role: Latin letters and digits from the name, made unique. */
async function newKey(name) {
  const base = name.replace(/[^A-Za-z0-9]/g, "").slice(0, MAX_KEY) || "Role";
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : String(n);
    const key = base.slice(0, MAX_KEY - suffix.length) + suffix;
    const taken = await queryFirst(
      "SELECT RoleKey FROM dbo.MstRole WHERE RoleKey = @RoleKey",
      { RoleKey: key },
    );
    if (!taken) return key;
  }
}

export async function addRole({ Name, PageKeys }) {
  const nameError = await checkName(Name);
  if (nameError) return invalid(nameError);
  const { keys, error } = await checkPageKeys(PageKeys);
  if (error) return invalid(error);

  const name = Name.trim();
  const pages = insertPages(keys);
  // Another name that shortens to the same key can be saved at the same moment;
  // the key is then taken, so pick the next one.
  for (let attempt = 1; ; attempt++) {
    const key = await newKey(name);
    try {
      const saved = await saveUnlessNameTaken(
        [
          `INSERT INTO dbo.MstRole (RoleKey, DisplayName, AppType, IsSystem)
       VALUES (@RoleKey, @Name, @AppType, 0);`,
          pages.sql,
        ],
        {
          RoleKey: key,
          Name: name,
          OwnKey: null,
          AppType: OFFICE_APP,
          ...pages.params,
        },
      );
      return saved ? succeeded({ key }, MSG_SAVED) : invalid(NAME_TAKEN);
    } catch (err) {
      if (err.number !== KEY_TAKEN_ERROR || attempt === KEY_ATTEMPTS) throw err;
    }
  }
}

export async function updateRole({ RoleKey, Name, PageKeys }) {
  const role = await getRole(RoleKey);
  if (!role) return invalid("Role not found.");
  if (role.isSystem) return invalid("Built-in roles cannot be changed.");
  const nameError = await checkName(Name, role.key);
  if (nameError) return invalid(nameError);
  const { keys, error } = await checkPageKeys(PageKeys);
  if (error) return invalid(error);

  const pages = insertPages(keys);
  const saved = await saveUnlessNameTaken(
    [
      "UPDATE dbo.MstRole SET DisplayName = @Name WHERE RoleKey = @RoleKey;",
      "DELETE FROM dbo.MapRolePage WHERE RoleKey = @RoleKey;",
      pages.sql,
    ],
    {
      RoleKey: role.key,
      Name: Name.trim(),
      OwnKey: role.key,
      ...pages.params,
    },
  );
  return saved ? succeeded({ key: role.key }, MSG_SAVED) : invalid(NAME_TAKEN);
}

export async function deleteRole({ RoleKey }) {
  const role = await getRole(RoleKey);
  if (!role) return invalid("Role not found.");
  if (role.isSystem) return invalid("Built-in roles cannot be deleted.");
  const row = await queryFirst(
    "SELECT COUNT(*) AS Cnt FROM dbo.MstUser WHERE Role = @RoleKey",
    { RoleKey: role.key },
  );
  if (Number(row?.Cnt || 0) > 0)
    return invalid(
      "Users still have this role. Move them to another role first.",
    );

  await execute(
    inTransaction(
      "DELETE FROM dbo.MapRolePage WHERE RoleKey = @RoleKey;",
      "DELETE FROM dbo.MstRole WHERE RoleKey = @RoleKey;",
    ),
    { RoleKey: role.key },
  );
  return succeeded(null, MSG_DELETED);
}
