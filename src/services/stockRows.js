// One stock entry per row, as the review list and Stock View both read it.

/** A SELECT of the entries matching `where` (a condition on TrnStockCount c). */
export const entryRows = (
  where,
  order = "ORDER BY c.CountDate DESC, c.CountId DESC",
) => `SELECT l.LineId, l.ItemId, l.ItemName, l.GroupName, l.UnitCode, l.Quantity,
     CONVERT(varchar(10), c.CountDate, 23) AS CountDate,
     c.CountId, c.CountNo, u.Name AS SubmittedBy
   FROM dbo.TrnStockCountLine l
   JOIN dbo.TrnStockCount c ON c.CountId = l.CountId
   JOIN dbo.MstUser u ON u.UserId = c.SubmittedBy
   WHERE ${where} ${order}`;

export const entryItem = (row) => ({
  countDate: row.CountDate,
  itemId: row.ItemId,
  itemName: row.ItemName,
  groupName: row.GroupName,
  unitCode: row.UnitCode,
  quantity: Number(row.Quantity),
  countId: row.CountId,
  countNo: row.CountNo,
  submittedBy: row.SubmittedBy,
});
