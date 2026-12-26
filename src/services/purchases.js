// Every purchase voucher in the live uploads, for the Purchase Vouchers page.
import { query, queryFirst } from "../db/index.js";
import {
  likePattern,
  paging,
  realDay,
  searchText,
} from "../utils/listFilters.js";
import { refused, succeeded } from "../utils/response.js";
import { CURRENT, totalOf } from "./gatePass/verify.js";

const money = (value) => Number(value || 0);

/**
 * One page of vouchers, newest first: a supplier's bill is one row.
 * filters: { page, pageSize, search, from, to }; dates are the voucher's own.
 */
export async function listPurchases(filters = {}) {
  const { page, pageSize } = paging(filters);
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search);

  // Tested per voucher, not per line, so its totals always cover all its items.
  const having = ["COUNT(*) > 0"];
  const params = {};
  if (from) {
    having.push("MIN(VoucherDate) >= @From");
    params.From = from;
  }
  if (to) {
    having.push("MIN(VoucherDate) <= @To");
    params.To = to;
  }
  if (search) {
    const fits = ["BillNo", "Particulars", "ItemGroup", "ItemDetails"]
      .map((name) => `${name} LIKE @Search ESCAPE '!'`)
      .join(" OR ");
    having.push(`MAX(CASE WHEN ${fits} THEN 1 ELSE 0 END) = 1`);
    params.Search = likePattern(search);
  }
  const vouchers = `FROM dbo.TrnDumpPurchaseRow WHERE ${CURRENT}
     GROUP BY Particulars, BillNo HAVING ${having.join(" AND ")}`;

  const [count, { recordset }] = await Promise.all([
    queryFirst(
      `SELECT COUNT(*) AS Cnt FROM (SELECT 1 AS One ${vouchers}) g`,
      params,
    ),
    query(
      `SELECT Particulars, BillNo, CONVERT(varchar(10), MIN(VoucherDate), 23) AS VoucherDate,
         COUNT(*) AS ItemCount, SUM(Amount) AS Amount, SUM(GstAmount) AS GstAmount
       ${vouchers}
       ORDER BY MIN(VoucherDate) DESC, Particulars, BillNo
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
      { ...params, Skip: (page - 1) * pageSize, Take: pageSize },
    ),
  ]);
  return succeeded({
    items: recordset.map((row) => ({
      date: row.VoucherDate,
      billNo: row.BillNo,
      supplier: row.Particulars,
      itemCount: Number(row.ItemCount),
      amount: money(row.Amount),
      gst: money(row.GstAmount),
      total: totalOf(row),
    })),
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
  });
}

/** The item lines of one supplier's bill, as the file had them. */
export async function purchaseItems({ bill, supplier } = {}) {
  const { recordset } = await query(
    `SELECT RowId, ItemGroup, ItemDetails, Quantity, Unit, Price, Amount, GstAmount
     FROM dbo.TrnDumpPurchaseRow
     WHERE BillNo = @BillNo AND Particulars = @Supplier AND ${CURRENT}
     ORDER BY RowId`,
    { BillNo: String(bill ?? ""), Supplier: String(supplier ?? "") },
  );
  if (!recordset.length) return refused("Purchase voucher not found.");
  return succeeded({
    items: recordset.map((row) => ({
      rowId: row.RowId,
      itemGroup: row.ItemGroup,
      itemDetails: row.ItemDetails,
      quantity: row.Quantity,
      unit: row.Unit,
      price: row.Price,
      amount: row.Amount,
      gst: row.GstAmount,
    })),
  });
}
