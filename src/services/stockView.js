import { execute, query, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { likePattern, realDay, searchText } from "../utils/listFilters.js";
import { refused, succeeded } from "../utils/response.js";
import { isAdmin } from "./roleService.js";
import { editEntry } from "./stockLine.js";
import { bit, trim } from "./stockQty.js";
import { entryItem, entryRows } from "./stockRows.js";

export async function listDates() {
  const rows = (
    await query(
      `SELECT CONVERT(varchar(10), c.CountDate, 23) AS CountDate,
         SUM(c.ItemCount) AS ItemCount
       FROM dbo.TrnStockCount c
       WHERE c.IsActive = 1 AND c.IsPublished = 1
       GROUP BY c.CountDate
       ORDER BY c.CountDate DESC`,
    )
  ).recordset;
  return succeeded({
    dates: rows.map((row) => ({
      countDate: String(row.CountDate).slice(0, 10),
      itemCount: Number(row.ItemCount),
    })),
  });
}

/**
 * Published stock entries, newest first. filters: { search, group, from, to }.
 * `groups` lists every group with entries in those dates.
 * shortcut: all are sent at once; page here when a reply nears 4.5 MB.
 */
export async function viewCount(filters = {}) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search);
  const group = String(filters.group ?? "").trim();
  // Filtered on the stored date, so its index can be used.
  const dated = ["c.IsActive = 1", "c.IsPublished = 1"];
  const where = ["1 = 1"];
  const params = {};
  if (from) {
    dated.push("c.CountDate >= @From");
    params.From = from;
  }
  if (to) {
    dated.push("c.CountDate <= @To");
    params.To = to;
  }
  if (group) {
    where.push("s.GroupName = @Group");
    params.Group = group;
  }
  if (search) {
    const fits = ["s.ItemName", "s.GroupName", "s.CountNo", "s.SubmittedBy"]
      .map((name) => `${name} LIKE @Search ESCAPE '!'`)
      .join(" OR ");
    where.push(`(${fits})`);
    params.Search = likePattern(search);
  }
  const entries = `(${entryRows(dated.join(" AND "), "")}) s`;
  const [lines, groups] = await Promise.all([
    query(
      `SELECT s.* FROM ${entries}
       WHERE ${where.join(" AND ")}
       ORDER BY s.CountDate DESC, s.CountId DESC, s.LineId DESC`,
      params,
    ),
    query(
      `SELECT DISTINCT s.GroupName FROM ${entries}
       ORDER BY s.GroupName`,
      params,
    ),
  ]);
  return succeeded({
    items: lines.recordset.map(entryItem),
    groups: groups.recordset.map((g) => g.GroupName),
  });
}

export async function editCount(body, user) {
  if (!isAdmin(user))
    return refused("Only Admin can edit a published stock entry.");
  return editEntry(body, true);
}

export async function voidCount(body, user) {
  if (!isAdmin(user)) return refused("Only Admin can delete a stock entry.");
  const id = Number(body.CountId);
  const reason = trim(body.Reason, 300);
  if (reason.error) return refused(`Reason ${reason.error}.`, VALIDATION_ERROR);
  const row = await queryFirst(
    `SELECT CountId, IsActive FROM dbo.TrnStockCount WHERE CountId = @Id`,
    { Id: id },
  );
  if (!row) return refused("That stock entry was not found.");
  if (!bit(row.IsActive))
    return refused("That stock entry is already deleted.");
  const changed = await execute(
    `UPDATE dbo.TrnStockCount
     SET IsActive = 0, VoidReason = @Reason, VoidedBy = @UserId, VoidedAt = GETDATE()
     WHERE CountId = @Id AND IsActive = 1`,
    { Id: id, Reason: reason.value, UserId: user.userId },
  );
  if (!changed) return refused("That stock entry is already deleted.");
  return succeeded(null, "Stock entry deleted.");
}
