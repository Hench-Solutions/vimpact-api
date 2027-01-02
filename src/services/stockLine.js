// Checks an entry's item and quantity, the same way when added and when edited.
import { execute, queryFirst } from "../db/index.js";
import { VALIDATION_ERROR } from "../utils/constants.js";
import { refused, succeeded } from "../utils/response.js";
import { bit, countDate, readQuantity } from "./stockQty.js";

/**
 * { value } to store, or { refusal }. `kept` is the line being edited: while its
 * item stays, so do its names, even if the item has since left the masters.
 */
export async function readLine(body, kept) {
  const itemId = Number(body.ItemId);
  if (!itemId) return { refusal: refused("Choose an item.", VALIDATION_ERROR) };
  let item = kept?.ItemId === itemId ? kept : null;
  if (!item) {
    item = await queryFirst(
      `SELECT i.ItemName, i.IsActive, g.GroupName, g.IsActive AS GroupActive,
         g.ShowInStockEntry, u.UnitCode, u.AllowsDecimals, u.IsActive AS UnitActive
       FROM dbo.MstStockItem i
       JOIN dbo.MstStockGroup g ON g.GroupId = i.GroupId
       JOIN dbo.MstStockUnit u ON u.UnitId = i.UnitId
       WHERE i.ItemId = @Id`,
      { Id: itemId },
    );
    if (!item || !bit(item.IsActive))
      return { refusal: refused("This item is no longer on the masters.") };
    if (
      !bit(item.GroupActive) ||
      !bit(item.ShowInStockEntry) ||
      !bit(item.UnitActive)
    )
      return {
        refusal: refused(`${item.ItemName} cannot be added on this screen.`),
      };
  }
  const qty = readQuantity(body.Quantity, bit(item.AllowsDecimals));
  if (qty.error)
    return {
      refusal: refused(`${item.ItemName}: ${qty.error}`, VALIDATION_ERROR),
    };
  return {
    value: {
      ItemId: itemId,
      Name: item.ItemName,
      Group: item.GroupName,
      Unit: item.UnitCode,
      Qty: qty.value,
    },
  };
}

/** Changes a waiting entry (published = false) or a published one. */
export async function editEntry(body, published) {
  const id = Number(body.CountId) || 0;
  const gone =
    published ?
      "That published entry was not found."
    : "That entry is no longer waiting for review.";
  const date = countDate(body.CountDate, body.tz);
  if (date.error) return refused(date.error, VALIDATION_ERROR);
  const kept = await queryFirst(
    `SELECT l.ItemId, l.ItemName, l.GroupName, l.UnitCode, u.AllowsDecimals
     FROM dbo.TrnStockCount c
     JOIN dbo.TrnStockCountLine l ON l.CountId = c.CountId
     LEFT JOIN dbo.MstStockUnit u ON u.UnitCode = l.UnitCode
     WHERE c.CountId = @Id AND c.IsActive = 1 AND c.IsPublished = @Published`,
    { Id: id, Published: published ? 1 : 0 },
  );
  if (!kept) return refused(gone);
  const line = await readLine(body, kept);
  if (line.refusal) return line.refusal;

  // The header is written first and stays locked, so a publish or delete in
  // between cannot slip the line past these conditions.
  const changed = await execute(
    `SET XACT_ABORT ON; BEGIN TRANSACTION;
     UPDATE dbo.TrnStockCount SET CountDate = @CountDate
     WHERE CountId = @Id AND IsActive = 1 AND IsPublished = @Published;
     UPDATE dbo.TrnStockCountLine
     SET ItemId = @ItemId, ItemName = @Name, GroupName = @Group,
       UnitCode = @Unit, Quantity = @Qty
     WHERE CountId = @Id AND EXISTS (SELECT 1 FROM dbo.TrnStockCount c
       WHERE c.CountId = @Id AND c.IsActive = 1 AND c.IsPublished = @Published);
     COMMIT TRANSACTION;`,
    {
      Id: id,
      Published: published ? 1 : 0,
      CountDate: date.value,
      ...line.value,
    },
  );
  if (!changed) return refused(gone);
  return succeeded(null, "Entry updated.");
}
