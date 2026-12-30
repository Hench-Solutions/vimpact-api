import { query, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { refused, succeeded } from "../utils/response.js";
import { bit, countDate, readQuantity } from "./stockQty.js";

const DUPLICATE_COUNT = 50011;

export async function entryOptions() {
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
         u.UnitCode, u.AllowsDecimals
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
  }));
  return succeeded({ groups, items });
}

/** Saves one item's quantity on a date as its own entry, so it can be voided alone. */
export async function addCount(body, user) {
  const date = countDate(body.CountDate ?? body.countDate, body.tz ?? body.Tz);
  if (date.error) return refused(date.error, VALIDATION_ERROR);
  const itemId = Number(body.ItemId ?? body.itemId);
  if (!itemId) return refused("Choose an item.", VALIDATION_ERROR);
  const item = await queryFirst(
    `SELECT i.ItemId, i.ItemName, i.IsActive, g.GroupName, g.IsActive AS GroupActive,
       g.ShowInStockEntry, u.UnitCode, u.AllowsDecimals, u.IsActive AS UnitActive
     FROM dbo.MstStockItem i
     JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
     JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
     WHERE i.ItemId = @Id`,
    { Id: itemId },
  );
  if (!item || !bit(item.IsActive))
    return refused("This item is no longer on the masters.");
  if (
    !bit(item.GroupActive) ||
    !bit(item.ShowInStockEntry) ||
    !bit(item.UnitActive)
  )
    return refused(`${item.ItemName} cannot be counted on this screen.`);
  const qty = readQuantity(
    body.Quantity ?? body.quantity,
    bit(item.AllowsDecimals),
  );
  if (qty.error)
    return refused(`${item.ItemName}: ${qty.error}`, VALIDATION_ERROR);

  try {
    // The check, the number and the line share one transaction, so a refused
    // entry skips no PSE number and two at once cannot both save.
    const saved = await queryFirst(
      `SET XACT_ABORT ON; BEGIN TRANSACTION;
       EXEC sp_getapplock @Resource = 'vimpact:stock-count', @LockMode = 'Exclusive', @LockOwner = 'Transaction';
       IF EXISTS (
         SELECT 1 FROM dbo.TrnStockCountLine l
         JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
         WHERE c.IsActive = 1 AND CONVERT(varchar(10), c.CountDate, 23) = @CountDate
           AND l.ItemId = @ItemId)
         THROW ${DUPLICATE_COUNT}, 'Already counted', 1;
       IF NOT EXISTS (SELECT 1 FROM dbo.TrnStockCountCounter WHERE CountYear = @Year)
         INSERT INTO dbo.TrnStockCountCounter (CountYear, LastNo) VALUES (@Year, 0);
       UPDATE dbo.TrnStockCountCounter SET LastNo = LastNo + 1 WHERE CountYear = @Year;
       INSERT INTO dbo.TrnStockCount
         (CountNo, CountDate, SubmittedBy, ItemCount, IsActive)
       OUTPUT INSERTED.CountId, INSERTED.CountNo
       SELECT
         CONCAT('PSE/', @Year, '/', CASE WHEN c.LastNo < 10000
           THEN RIGHT(CONCAT('0000', c.LastNo), 4) ELSE CAST(c.LastNo AS varchar(11)) END),
         @CountDate, @UserId, 1, 1
       FROM dbo.TrnStockCountCounter c
       WHERE c.CountYear = @Year;
       INSERT INTO dbo.TrnStockCountLine
         (CountId, ItemId, ItemName, GroupName, UnitCode, Quantity)
       VALUES (SCOPE_IDENTITY(), @ItemId, @Name, @Group, @Unit, @Qty);
       COMMIT TRANSACTION;`,
      {
        CountDate: date.value,
        Year: Number(date.value.slice(0, 4)),
        UserId: user.userId,
        ItemId: itemId,
        Name: item.ItemName,
        Group: item.GroupName,
        Unit: item.UnitCode,
        Qty: qty.value,
      },
    );
    return succeeded(
      { countId: saved.CountId, countNo: saved.CountNo, countDate: date.value },
      "Stock added.",
    );
  } catch (err) {
    if (err.number === DUPLICATE_COUNT)
      return refused(`${item.ItemName} is already counted on this date.`);
    throw err;
  }
}
