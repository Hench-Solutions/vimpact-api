import { execute, query, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { refused, succeeded } from "../utils/response.js";
import { readLine } from "./stockLine.js";
import { bit, countDate } from "./stockQty.js";
import { entryItem, entryRows } from "./stockRows.js";

export async function entryOptions() {
  const [groupRows, itemRows] = await Promise.all([
    query(`SELECT GroupId, GroupName FROM dbo.MstStockGroup
       WHERE IsActive = 1 AND ShowInStockEntry = 1
       ORDER BY GroupName`),
    query(`SELECT i.ItemId, i.ItemName, i.SkuCode, i.GroupId, g.GroupName,
         u.UnitCode, u.AllowsDecimals
       FROM dbo.MstStockItem i
       JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
       JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
       WHERE i.IsActive = 1 AND g.IsActive = 1 AND g.ShowInStockEntry = 1
         AND u.IsActive = 1
       ORDER BY g.GroupName, i.ItemName`),
  ]);
  const groups = groupRows.recordset.map((g) => ({
    groupId: g.GroupId,
    groupName: g.GroupName,
  }));
  const items = itemRows.recordset.map((i) => ({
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

/**
 * Saves one item's quantity as its own entry, even if that item has one on the
 * date. It is not shown in Stock View until it is published.
 */
export async function addCount(body, user) {
  const date = countDate(body.CountDate, body.tz);
  if (date.error) return refused(date.error, VALIDATION_ERROR);
  const line = await readLine(body);
  if (line.refusal) return line.refusal;
  // The number and the line share one transaction, so a failed entry skips
  // no PSE number.
  const saved = await queryFirst(
    `SET XACT_ABORT ON; BEGIN TRANSACTION;
     EXEC sp_getapplock @Resource = 'vimpact:stock-count', @LockMode = 'Exclusive', @LockOwner = 'Transaction';
     IF NOT EXISTS (SELECT 1 FROM dbo.TrnStockCountCounter WHERE CountYear = @Year)
       INSERT INTO dbo.TrnStockCountCounter (CountYear, LastNo) VALUES (@Year, 0);
     UPDATE dbo.TrnStockCountCounter SET LastNo = LastNo + 1 WHERE CountYear = @Year;
     INSERT INTO dbo.TrnStockCount
       (CountNo, CountDate, SubmittedBy, ItemCount, IsActive, IsPublished)
     OUTPUT INSERTED.CountId, INSERTED.CountNo
     SELECT
       CONCAT('PSE/', @Year, '/', CASE WHEN c.LastNo < 10000
         THEN RIGHT(CONCAT('0000', c.LastNo), 4) ELSE CAST(c.LastNo AS varchar(11)) END),
       @CountDate, @UserId, 1, 1, 0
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
      ...line.value,
    },
  );
  return succeeded(
    { countId: saved.CountId, countNo: saved.CountNo },
    "Stock added.",
  );
}

/** Everyone's entries waiting for review, newest first. */
export async function listDrafts() {
  const rows = (await query(entryRows("c.IsActive = 1 AND c.IsPublished = 0")))
    .recordset;
  return succeeded({ items: rows.map(entryItem) });
}

/** Publishes the named entries only, so nothing the reviewer has not seen goes out. */
export async function publishDrafts(body, user) {
  const ids = Array.isArray(body.CountIds) ? body.CountIds.map(Number) : [];
  // SQL Server takes about 2,100 parameters in one statement.
  if (!ids.length || ids.length > 2000 || !ids.every(Number.isInteger))
    return refused("Choose the entries to publish.", VALIDATION_ERROR);
  const params = { UserId: user.userId };
  const names = ids.map((id, i) => {
    params[`Id${i}`] = id;
    return `@Id${i}`;
  });
  const published = await execute(
    `UPDATE dbo.TrnStockCount
     SET IsPublished = 1, PublishedBy = @UserId, PublishedAt = GETDATE()
     WHERE IsActive = 1 AND IsPublished = 0 AND CountId IN (${names.join(", ")})`,
    params,
  );
  if (!published) return refused("Those entries are no longer waiting.");
  return succeeded(
    { published },
    `${published} ${published === 1 ? "entry" : "entries"} published.`,
  );
}

/** Takes a wrong entry out of the review list. The record is kept. */
export async function removeDraft(body, user) {
  const changed = await execute(
    `UPDATE dbo.TrnStockCount
     SET IsActive = 0, VoidReason = 'Removed before publishing',
       VoidedBy = @UserId, VoidedAt = GETDATE()
     WHERE CountId = @Id AND IsActive = 1 AND IsPublished = 0`,
    { Id: Number(body.CountId) || 0, UserId: user.userId },
  );
  if (!changed) return refused("That entry is no longer waiting for review.");
  return succeeded(null, "Entry removed.");
}
