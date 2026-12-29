import { execute, query, queryFirst } from "../db/index.js";
import {
  ADMIN_ROLE,
  SUPER_ADMIN_ROLE,
  VALIDATION_ERROR,
} from "../utils/constants.js";
import { likePattern, realDay, searchText } from "../utils/listFilters.js";
import { refused, succeeded } from "../utils/response.js";
import { bit, trim } from "./stockQty.js";

export async function listDates(filters = {}) {
  const month = String(filters.month ?? "").trim();
  const monthOk = /^\d{4}-\d{2}$/.test(month) ? month : "";
  const rows = (
    await query(
      `SELECT c.CountId, CONVERT(varchar(10), c.CountDate, 23) AS CountDate,
         c.CountNo, c.ItemCount, c.TotalAmount, u.Name AS SubmittedBy
       FROM dbo.TrnStockCount c
       JOIN dbo.MstUser u ON u.UserId = c.SubmittedBy
       WHERE c.IsActive = 1
       ORDER BY c.CountDate DESC, c.CountId`,
    )
  ).recordset;
  const byDate = new Map();
  for (const row of rows) {
    const date = String(row.CountDate).slice(0, 10);
    if (monthOk && !date.startsWith(monthOk)) continue;
    const entry = byDate.get(date) ?? {
      countDate: date,
      itemCount: 0,
      totalAmount: 0,
      people: [],
      entries: [],
    };
    entry.itemCount += Number(row.ItemCount);
    entry.totalAmount =
      Math.round((entry.totalAmount + Number(row.TotalAmount)) * 100) / 100;
    if (!entry.people.includes(row.SubmittedBy))
      entry.people.push(row.SubmittedBy);
    entry.entries.push({
      countId: row.CountId,
      countNo: row.CountNo,
      itemCount: Number(row.ItemCount),
      totalAmount: Number(row.TotalAmount),
      submittedBy: row.SubmittedBy,
    });
    byDate.set(date, entry);
  }
  return succeeded({ dates: [...byDate.values()] });
}

export async function viewCount(filters = {}) {
  const date = realDay(filters.date);
  if (!date) return refused("Choose a counting date.", VALIDATION_ERROR);
  const search = searchText(filters.search);
  const group = String(filters.group ?? "").trim();
  const where = [
    "c.IsActive = 1",
    "CONVERT(varchar(10), c.CountDate, 23) = @Date",
  ];
  const params = { Date: date };
  if (search) {
    where.push("l.ItemName LIKE @Search ESCAPE '!'");
    params.Search = likePattern(search);
  }
  if (group) {
    where.push("l.GroupName = @Group");
    params.Group = group;
  }
  const lines = (
    await query(
      `SELECT l.ItemId, l.ItemName, l.GroupName, l.UnitCode, l.Quantity,
         l.Price, l.Amount, c.CountNo
       FROM dbo.TrnStockCountLine l
       JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
       WHERE ${where.join(" AND ")}
       ORDER BY l.GroupName, l.ItemName`,
      params,
    )
  ).recordset;
  const previous = await previousQty(
    date,
    lines.map((l) => l.ItemId),
  );
  const items = lines.map((l) => {
    const prev = previous.get(l.ItemId);
    const quantity = Number(l.Quantity);
    return {
      itemId: l.ItemId,
      itemName: l.ItemName,
      groupName: l.GroupName,
      unitCode: l.UnitCode,
      quantity,
      change: prev == null ? null : Math.round((quantity - prev) * 1000) / 1000,
      price: Number(l.Price),
      amount: Number(l.Amount),
      countNo: l.CountNo,
    };
  });
  const totalAmount =
    items.reduce((sum, row) => sum + Math.round(row.amount * 100), 0) / 100;
  return succeeded({ items, totalAmount });
}

async function previousQty(date, itemIds) {
  const map = new Map();
  if (!itemIds.length) return map;
  const params = { Date: date };
  const marks = itemIds.map((id, i) => {
    params[`Item${i}`] = id;
    return `@Item${i}`;
  });
  const rows = (
    await query(
      `SELECT l.ItemId, l.Quantity
       FROM dbo.TrnStockCountLine l
       JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
       WHERE c.IsActive = 1
         AND CONVERT(varchar(10), c.CountDate, 23) < @Date
         AND l.ItemId IN (${marks.join(", ")})
       ORDER BY c.CountDate DESC`,
      params,
    )
  ).recordset;
  for (const row of rows) {
    if (!map.has(row.ItemId)) map.set(row.ItemId, Number(row.Quantity));
  }
  return map;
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
