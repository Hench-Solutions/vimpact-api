// Loads the current rows of the four documents for the reconciliation.
import { query } from "../../db/index.js";
import { realDay } from "../../utils/listFilters.js";
import { succeeded } from "../../utils/response.js";
import { COLUMNS, GROUPS, reconcile } from "./build.js";

/** Rows of uploads that count; a later upload's rows replace older ones. */
const CURRENT =
  "IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')";

const rows = async (sql, params) => (await query(sql, params)).recordset || [];

/** filters: { from, to }, invoice dates. Sales returns are left out. */
export async function reconciliation(filters = {}) {
  const where = [CURRENT, "BillNo NOT LIKE 'SR-%'"];
  const params = {};
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  if (from) {
    where.push("InvoiceDate >= @From");
    params.From = from;
  }
  if (to) {
    where.push("InvoiceDate <= @To");
    params.To = to;
  }
  // shortcut: every current row is read on each request, filter by period in SQL when a year of files makes it slow.
  const [invoices, irns, payments, bank] = await Promise.all([
    // The report's "BUSY amount" is the sheet's AMT WITH GST column, which holds no GST.
    rows(
      `SELECT BillNo, CONVERT(varchar(10), MIN(InvoiceDate), 23) AS InvoiceDate,
         MIN(Particulars) AS Party, SUM(AmountWithGst) AS Amount
       FROM dbo.TrnDumpInvoiceRow WHERE ${where.join(" AND ")}
       GROUP BY BillNo ORDER BY MIN(InvoiceDate), BillNo`,
      params,
    ),
    rows(
      `SELECT IrnId, IrnStatus, VendorInvoiceId, InvoiceId,
         CONVERT(varchar(10), IrnCreatedAt, 23) AS IrnDate, InvoiceQuantity,
         ReceivedQuantity, RejectedQuantity, RejectionReason, InvoiceAmount
       FROM dbo.TrnDumpGrnRow WHERE ${CURRENT}`,
    ),
    rows(
      `SELECT InvoiceNumber, InvoiceType, InvoiceAmount, ErpId, TdsAmount,
         PaymentAmount, CONVERT(varchar(10), PaymentDate, 23) AS PaymentDate,
         UtrNumber, BankCharges, CheckNumber
       FROM dbo.TrnDumpPayoutRow WHERE ${CURRENT}`,
    ),
    rows(
      `SELECT CONVERT(varchar(10), TxnDate, 23) AS TxnDate, RefNo, Deposit
       FROM dbo.TrnDumpBankRow WHERE ${CURRENT} AND Deposit > 0`,
    ),
  ]);
  return succeeded({
    columns: COLUMNS,
    groups: GROUPS,
    ...reconcile({ invoices, irns, payments, bank }),
  });
}
