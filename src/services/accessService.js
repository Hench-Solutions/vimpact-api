import { query } from "../db/index.js";
import { ADMIN_ROLE, GUARD_APP, SUPER_ADMIN_ROLE } from "../utils/constants.js";

/**
 * What an active user may use right now, or null. Read on every request so
 * changes apply at once, so it is one query: one trip to the database.
 */
export async function getAccess(userId) {
  // Super Admin always has every page. Everyone else has the pages their role
  // is given; Admin-only pages count for Admin alone, whatever is stored.
  // Guard-app roles have no office pages.
  const result = await query(
    `SELECT u.UserId, u.Name, r.RoleKey, r.DisplayName, r.AppType,
       p.PageKey, p.SectionTitle, p.Title, p.Path, p.Description, p.IsComingSoon
     FROM dbo.MstUser u
     JOIN dbo.MstRole r ON r.RoleKey = u.Role
     LEFT JOIN dbo.MstPage p
       ON r.AppType <> @GuardApp AND p.IsComingSoon = 0
      AND (r.RoleKey = @SuperAdminRole OR (
            (p.IsAdminOnly = 0 OR r.RoleKey = @AdminRole) AND EXISTS (
              SELECT 1 FROM dbo.MapRolePage m
              WHERE m.RoleKey = r.RoleKey AND m.PageKey = p.PageKey)))
     WHERE u.UserId = @UserId AND u.IsActive = 1
     ORDER BY p.SortOrder`,
    {
      UserId: userId,
      SuperAdminRole: SUPER_ADMIN_ROLE,
      AdminRole: ADMIN_ROLE,
      GuardApp: GUARD_APP,
    },
  );
  const rows = result.recordset || [];
  const [user] = rows;
  if (!user) return null;
  return {
    userId: user.UserId,
    name: user.Name,
    role: user.RoleKey,
    roleName: user.DisplayName,
    appType: user.AppType,
    pages: rows
      .filter((row) => row.PageKey)
      .map((row) => ({
        key: row.PageKey,
        section: row.SectionTitle,
        title: row.Title,
        path: row.Path,
        description: row.Description,
        comingSoon: !!row.IsComingSoon,
      })),
  };
}

/** The shape the office app uses for its sidebar and routes. */
export function toClientAccess({ userId, name, role, roleName, pages }) {
  return {
    userId,
    name,
    role,
    roleName,
    homePath: pages[0]?.path ?? null,
    pages,
  };
}
