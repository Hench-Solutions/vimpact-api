import { query, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { refused, succeeded } from "../utils/response.js";
import {
  bit,
  countDate,
  lineAmount,
  readQuantity,
  todayIso,
} from "./stockQty.js";

const DUPLICATE_COUNT = 50011;

export async function entryOptions(filters = {}) {
  const asked = filters.date || filters.countDate;
  const date = countDate(asked || todayIso(filters.tz), filters.tz);
  if (date.error) return refused(date.error, VALIDATION_ERROR);
  const countDay = date.value;
  const groups = (
    await query(
      `SELECT GroupId, GroupName FROM dbo.MstStockGroup
       WHERE IsActive = 1 AND ShowInStockEntry = 1
       ORDER BY GroupName`,
    )
  ).recordset.map((g) => ({ groupId: g.GroupId, groupName: g.GroupName }));
  const items = (
    await query(
      `SELECT i.ItemId, i.ItemName, i.SkuCode, i.GroupId, g.GroupName, i.UnitId,
         u.UnitCode, u.AllowsDecimals, i.Price
       FROM dbo.MstStockItem i
       JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
       JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
       WHERE i.IsActive = 1 AND g.IsActive = 1 AND g.ShowInStockEntry = 1
         AND u.IsActive = 1
       ORDER BY g.GroupName, i.ItemName`,
    )
  ).recordset.map((i) => ({
    itemId: i.ItemId,
    itemName: i.ItemName,
    skuCode: i.SkuCode || null,
    groupId: i.GroupId,
    groupName: i.GroupName,
    unitCode: i.UnitCode,
    allowsDecimals: bit(i.AllowsDecimals),
    price: Number(i.Price),
  }));
  const counted = (
    await query(
      `SELECT l.ItemId, c.CountNo
       FROM dbo.TrnStockCountLine l
       JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
       WHERE c.IsActive = 1 AND CONVERT(varchar(10), c.CountDate, 23) = @Date`,
      { Date: countDay },
    )
  ).recordset.map((r) => ({ itemId: r.ItemId, countNo: r.CountNo }));
  const entries = (
    await query(
      `SELECT c.CountId, c.CountNo, c.ItemCount, c.TotalAmount, u.Name AS SubmittedBy
       FROM dbo.TrnStockCount c
       JOIN dbo.MstUser u ON u.UserId = c.SubmittedBy
       WHERE c.IsActive = 1 AND CONVERT(varchar(10), c.CountDate, 23) = @Date
       ORDER BY c.CountId`,
      { Date: countDay },
    )
  ).recordset.map((r) => ({
    countId: r.CountId,
    countNo: r.CountNo,
    itemCount: Number(r.ItemCount),
    totalAmount: Number(r.TotalAmount),
    submittedBy: r.SubmittedBy,
  }));
  return succeeded({
    groups,
    items,
    counted,
    entries,
  });
}

export async function submitCount(body, user) {
  const date = countDate(body.CountDate ?? body.countDate, body.tz ?? body.Tz);
  if (date.error) return refused(date.error, VALIDATION_ERROR);
  const lines = body.Lines ?? body.lines;
  if (!Array.isArray(lines) || !lines.length)
    return refused(
      "Add at least one item before submitting.",
      VALIDATION_ERROR,
    );

  const prepared = [];
  const seen = new Set();
  for (const line of lines) {
    const itemId = Number(line.ItemId ?? line.itemId);
    if (!itemId) return refused("Each line needs an item.", VALIDATION_ERROR);
    if (seen.has(itemId))
      return refused("The same item cannot be added twice.", VALIDATION_ERROR);
    seen.add(itemId);
    const item = await queryFirst(
      `SELECT i.ItemId, i.ItemName, i.IsActive, g.GroupName, g.IsActive AS GroupActive,
         g.ShowInStockEntry, u.UnitCode, u.AllowsDecimals, u.IsActive AS UnitActive, i.Price
       FROM dbo.MstStockItem i
       JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
       JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
       WHERE i.ItemId = @Id`,
      { Id: itemId },
    );
    if (!item || !bit(item.IsActive))
      return refused("One of the items is no longer on the masters.");
    if (
      !bit(item.GroupActive) ||
      !bit(item.ShowInStockEntry) ||
      !bit(item.UnitActive)
    )
      return refused(`${item.ItemName} cannot be counted on this screen.`);
    const qty = readQuantity(
      line.Quantity ?? line.quantity,
      bit(item.AllowsDecimals),
    );
    if (qty.error)
      return refused(`${item.ItemName}: ${qty.error}`, VALIDATION_ERROR);
    const price = Number(item.Price);
    prepared.push({
      itemId,
      itemName: item.ItemName,
      groupName: item.GroupName,
      unitCode: item.UnitCode,
      price,
      quantity: qty.value,
      amount: lineAmount(qty.value, price),
    });
  }

  const year = Number(date.value.slice(0, 4));
  const total =
    prepared.reduce((sum, line) => sum + Math.round(line.amount * 100), 0) /
    100;
  const params = {
    CountDate: date.value,
    Year: year,
    UserId: user.userId,
    ItemCount: prepared.length,
    TotalAmount: total,
  };
  const duplicate = prepared
    .map((line, i) => {
      params[`Item${i}`] = line.itemId;
      return `@Item${i}`;
    })
    .join(", ");
  const lineInserts = prepared
    .map((line, i) => {
      params[`Name${i}`] = line.itemName;
      params[`Group${i}`] = line.groupName;
      params[`Unit${i}`] = line.unitCode;
      params[`Price${i}`] = line.price;
      params[`Qty${i}`] = line.quantity;
      params[`Amt${i}`] = line.amount;
      return `INSERT INTO dbo.TrnStockCountLine
        (CountId, ItemId, ItemName, GroupName, UnitCode, Price, Quantity, Amount)
        VALUES (@CountId, @Item${i}, @Name${i}, @Group${i}, @Unit${i}, @Price${i}, @Qty${i}, @Amt${i});`;
    })
    .join("\n");

  try {
    // Numbering stays inside the same transaction as the duplicate check, so a
    // refused submit does not skip the next PSE number.
    const saved = await queryFirst(
      `SET XACT_ABORT ON; BEGIN TRANSACTION;
       EXEC sp_getapplock @Resource = 'vimpact:stock-count', @LockMode = 'Exclusive', @LockOwner = 'Transaction';
       IF EXISTS (
         SELECT 1 FROM dbo.TrnStockCountLine l
         JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
         WHERE c.IsActive = 1 AND CONVERT(varchar(10), c.CountDate, 23) = @CountDate
           AND l.ItemId IN (${duplicate}))
         THROW ${DUPLICATE_COUNT}, 'Already counted', 1;
       IF NOT EXISTS (SELECT 1 FROM dbo.TrnStockCountCounter WHERE CountYear = @Year)
         INSERT INTO dbo.TrnStockCountCounter (CountYear, LastNo) VALUES (@Year, 0);
       UPDATE dbo.TrnStockCountCounter SET LastNo = LastNo + 1 WHERE CountYear = @Year;
       INSERT INTO dbo.TrnStockCount
         (CountNo, CountDate, SubmittedBy, ItemCount, TotalAmount, IsActive)
       OUTPUT INSERTED.CountId, INSERTED.CountNo
       SELECT
         CONCAT('PSE/', @Year, '/', RIGHT(CONCAT('0000', c.LastNo), 4)),
         @CountDate, @UserId, @ItemCount, @TotalAmount, 1
       FROM dbo.TrnStockCountCounter c
       WHERE c.CountYear = @Year;
       COMMIT TRANSACTION;`,
      params,
    );
    params.CountId = saved?.CountId;
    params.CountNo = saved?.CountNo;
    if (!params.CountId) throw new Error("Count was not saved.");
    await query(lineInserts, params);
  } catch (err) {
    if (err.number === DUPLICATE_COUNT)
      return refused("One of these items is already counted on this date.");
    throw err;
  }
  return succeeded(
    { countId: params.CountId, countNo: params.CountNo, countDate: date.value },
    "Count submitted.",
  );
}
