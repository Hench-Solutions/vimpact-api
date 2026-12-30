import { execute, query, queryFirst } from "../db/index.js";
import {
  ADMIN_ROLE,
  SUPER_ADMIN_ROLE,
  VALIDATION_ERROR,
} from "../utils/constants.js";
import { likePattern, realDay, searchText } from "../utils/listFilters.js";
import { refused, succeeded } from "../utils/response.js";
import { bit, trim } from "./stockQty.js";

export async function listDates() {
  const rows = (
    await query(
      `SELECT CONVERT(varchar(10), c.CountDate, 23) AS CountDate,
         SUM(c.ItemCount) AS ItemCount
       FROM dbo.TrnStockCount c
       WHERE c.IsActive = 1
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
 * Counted items, newest first, each with its change from that item's count
 * before. filters: { search, group, from, to }. `groups` lists every group
 * counted in those dates.
 * shortcut: all are sent at once; page here when a reply nears 4.5 MB.
 */
export async function viewCount(filters = {}) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search);
  const group = String(filters.group ?? "").trim();
  const where = ["1 = 1"];
  const params = {};
  if (from) {
    where.push("s.CountDate >= @From");
    params.From = from;
  }
  if (to) params.To = to;
  const inDates = where.join(" AND ");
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
  // The count before may lie outside the dates and filters asked for.
  const counted = `(SELECT l.LineId, l.ItemId, l.ItemName, l.GroupName, l.UnitCode,
         l.Quantity, CONVERT(varchar(10), c.CountDate, 23) AS CountDate,
         c.CountId, c.CountNo, c.ItemCount, u.Name AS SubmittedBy,
         LAG(l.Quantity) OVER (PARTITION BY l.ItemId ORDER BY c.CountDate, c.CountId) AS Previous
       FROM dbo.TrnStockCountLine l
       JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
       JOIN dbo.MstUser u ON u.UserId = c.SubmittedBy
       WHERE c.IsActive = 1${to ? " AND CONVERT(varchar(10), c.CountDate, 23) <= @To" : ""}) s`;
  const [lines, groups] = await Promise.all([
    query(
      `SELECT s.* FROM ${counted}
       WHERE ${where.join(" AND ")}
       ORDER BY s.CountDate DESC, s.CountId DESC, s.LineId DESC`,
      params,
    ),
    query(
      `SELECT DISTINCT s.GroupName FROM ${counted}
       WHERE ${inDates} ORDER BY s.GroupName`,
      params,
    ),
  ]);
  const items = lines.recordset.map((l) => {
    const quantity = Number(l.Quantity);
    return {
      countDate: l.CountDate,
      itemId: l.ItemId,
      itemName: l.ItemName,
      groupName: l.GroupName,
      unitCode: l.UnitCode,
      quantity,
      change:
        l.Previous == null ?
          null
        : Math.round((quantity - Number(l.Previous)) * 1000) / 1000,
      countId: l.CountId,
      countNo: l.CountNo,
      entryItems: Number(l.ItemCount),
      submittedBy: l.SubmittedBy,
    };
  });
  return succeeded({
    items,
    groups: groups.recordset.map((g) => g.GroupName),
  });
}

export async function voidCount(body, user) {
  if (user.role !== ADMIN_ROLE && user.role !== SUPER_ADMIN_ROLE)
    return refused("Only Admin can void a count.");
  const id = Number(body.CountId ?? body.countId);
  const reason = trim(body.Reason ?? body.reason, 300);
  if (reason.error) return refused(`Reason ${reason.error}.`, VALIDATION_ERROR);
  const row = await queryFirst(
    `SELECT CountId, IsActive FROM dbo.TrnStockCount WHERE CountId = @Id`,
    { Id: id },
  );
  if (!row) return refused("That count was not found.");
  if (!bit(row.IsActive)) return refused("That count is already void.");
  await execute(
    `UPDATE dbo.TrnStockCount
     SET IsActive = 0, VoidReason = @Reason, VoidedBy = @UserId, VoidedAt = GETDATE()
     WHERE CountId = @Id AND IsActive = 1`,
    { Id: id, Reason: reason.value, UserId: user.userId },
  );
  return succeeded(null, "Count voided.");
}
