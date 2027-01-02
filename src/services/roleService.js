import { execute, query, queryFirst } from "../db/index.js";
import {
  ADMIN_ROLE,
  MSG_DELETED,
  MSG_SAVED,
  OFFICE_APP,
  SUPER_ADMIN_ROLE,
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

/** `user` is the signed-in person's access, as requireAuth sets it. */
export const isSuperAdmin = (user) => user?.role === SUPER_ADMIN_ROLE;

/** Admin or Super Admin: the two who may change or delete what others rely on. */
export const isAdmin = (user) =>
  user?.role === ADMIN_ROLE || isSuperAdmin(user);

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

/** Roles, without Super Admin unless a Super Admin is asking. */
export async function listRoles(user) {
  const [roles, map] = await Promise.all([
    query(
      `SELECT r.RoleKey, r.DisplayName, r.AppType, r.IsSystem,
       (SELECT COUNT(*) FROM dbo.MstUser u WHERE u.Role = r.RoleKey) AS UserCount
     FROM dbo.MstRole r
     ORDER BY r.IsSystem DESC, r.DisplayName`,
    ),
    query("SELECT RoleKey, PageKey FROM dbo.MapRolePage"),
  ]);
  return succeeded(
    (roles.recordset || [])
      .filter((row) => isSuperAdmin(user) || row.RoleKey !== SUPER_ADMIN_ROLE)
      .map((row) => ({
        key: row.RoleKey,
        name: row.DisplayName,
        appType: row.AppType,
        isSystem: !!row.IsSystem,
        canEditPages: canEditPages(row.RoleKey, !!row.IsSystem, user),
        userCount: Number(row.UserCount),
        pageKeys: (map.recordset || [])
          .filter((m) => m.RoleKey === row.RoleKey)
          .map((m) => m.PageKey),
      })),
  );
}

/** Added roles, and Admin's pages if a Super Admin is asking. */
const canEditPages = (key, isSystem, user) =>
  !isSystem || (key === ADMIN_ROLE && isSuperAdmin(user));

async function allPages() {
  const result = await query(
    `SELECT PageKey, SectionTitle, Title, IsAdminOnly, IsComingSoon
     FROM dbo.MstPage WHERE IsComingSoon = 0 ORDER BY SortOrder`,
  );
  return (result.recordset || []).map((row) => ({
    key: row.PageKey,
    section: row.SectionTitle,
    title: row.Title,
    adminOnly: !!row.IsAdminOnly,
    comingSoon: !!row.IsComingSoon,
  }));
}

/** The pages this person may see and give: all for a Super Admin, else their own. */
async function pagesFor(user) {
  const pages = await allPages();
  if (isSuperAdmin(user)) return pages;
  const own = new Set((user?.pages ?? []).map((p) => p.key));
  return pages.filter((p) => own.has(p.key));
}

export async function listPages(user) {
  return succeeded(await pagesFor(user));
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

/**
 * The role's new page keys, or an error message. Only pages this person can see
 * may be given, Admin-only ones to Admin alone; pages they cannot see stay as
 * they were.
 */
async function checkPageKeys(pageKeys, roleKey, user) {
  if (!Array.isArray(pageKeys)) return { error: "PageKeys must be a list." };
  const visible = await pagesFor(user);
  const allowed = new Set(
    visible
      .filter((p) => !p.adminOnly || roleKey === ADMIN_ROLE)
      .map((p) => p.key),
  );
  if (!pageKeys.every((key) => allowed.has(key)))
    return { error: "One of the pages cannot be given to this role." };
  const seen = new Set(visible.map((p) => p.key));
  const hidden =
    roleKey === null ?
      []
    : (
        await query(
          "SELECT PageKey FROM dbo.MapRolePage WHERE RoleKey = @RoleKey",
          { RoleKey: roleKey },
        )
      ).recordset
        .map((row) => row.PageKey)
        .filter((key) => !seen.has(key));
  return { keys: [...new Set([...pageKeys, ...hidden])] };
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

export async function addRole({ Name, PageKeys }, user) {
  const nameError = await checkName(Name);
  if (nameError) return invalid(nameError);
  const { keys, error } = await checkPageKeys(PageKeys, null, user);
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

export async function updateRole({ RoleKey, Name, PageKeys }, user) {
  const role = await getRole(RoleKey);
  if (!role) return invalid("Role not found.");
  if (!canEditPages(role.key, role.isSystem, user))
    return invalid("Built-in roles cannot be changed.");
  // A built-in role keeps its name; only Admin's pages can change.
  const name = role.isSystem ? role.name : Name;
  const nameError = await checkName(name, role.key);
  if (nameError) return invalid(nameError);
  const { keys, error } = await checkPageKeys(PageKeys, role.key, user);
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
      Name: name.trim(),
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
