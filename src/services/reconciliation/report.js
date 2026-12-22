// Loads the current rows of the four documents for the reconciliation, and
// keeps each invoice's status so a closed invoice is not worked out again.
import { execute, query, queryFirst } from "../../db/index.js";
import { realDay, searchText } from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";
import { COLUMNS, GROUPS, reconcile, todayInIndia } from "./build.js";
import { waitDays } from "./settings.js";

/** Rows of uploads that count; a later upload's rows replace older ones. */
const CURRENT =
  "IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')";
/** Statuses in the order the summary shows them; others follow. */
const STATUS_ORDER = [
  "Fully paid",
  "Partly paid",
  "Paid, not in bank",
  "Awaiting payment",
  "Payment Due",
  "Awaiting IRN",
  "IRN Pending",
];
/** Invoices saved per statement: six values each, and SQL Server allows 2,100. */
const SAVE_CHUNK = 100;

const rows = async (sql, params) => (await query(sql, params)).recordset || [];

/** Fully paid, every payment seen in the bank and nothing held back: nothing left to follow. */
export const isClosed = (row) =>
  row.Status === "Fully paid" && row.Checks === "" && row.Balance <= 1;

const cents = (amount) => Math.round(Number(amount) * 100);

/** Closed invoices saved earlier, if still the same invoice. */
async function savedClosed(invoices, params, where) {
  const saved = new Map();
  try {
    const found = await rows(
      `SELECT BillNo, CONVERT(varchar(10), InvoiceDate, 23) AS InvoiceDate,
         BusyAmount, Result
       FROM dbo.TrnInvoiceRecon WHERE IsClosed = 1 AND ${where}`,
      params,
    );
    const bySaved = new Map(found.map((r) => [r.BillNo, r]));
    for (const invoice of invoices) {
      const row = bySaved.get(invoice.BillNo);
      if (
        row?.InvoiceDate === invoice.InvoiceDate &&
        cents(row.BusyAmount) === cents(invoice.Amount)
      )
        saved.set(invoice.BillNo, JSON.parse(row.Result));
    }
  } catch (err) {
    // Without the table (not created yet) every invoice is worked out.
    console.error("Saved reconciliation statuses unavailable:", err.message);
  }
  return saved;
}

/** Remembers each invoice's status; only closed ones keep their whole row. */
async function saveStatuses(fresh) {
  try {
    for (let start = 0; start < fresh.length; start += SAVE_CHUNK) {
      const chunk = fresh.slice(start, start + SAVE_CHUNK);
      const params = {};
      const values = chunk.map((row, i) => {
        const closed = isClosed(row);
        Object.assign(params, {
          [`b${i}`]: row.BillNo,
          [`d${i}`]: row.InvoiceDate,
          [`a${i}`]: row.BusyAmount,
          [`s${i}`]: row.Status,
          [`c${i}`]: closed ? 1 : 0,
          [`r${i}`]: closed ? JSON.stringify(row) : null,
        });
        return `(@b${i}, @d${i}, @a${i}, @s${i}, @c${i}, @r${i})`;
      });
      await execute(
        `SET XACT_ABORT ON; BEGIN TRAN;
         DELETE FROM dbo.TrnInvoiceRecon WHERE BillNo IN (${chunk.map((_, i) => `@b${i}`).join(", ")});
         INSERT INTO dbo.TrnInvoiceRecon (BillNo, InvoiceDate, BusyAmount, Status, IsClosed, Result)
         VALUES ${values.join(", ")};
         COMMIT`,
        params,
      );
    }
  } catch (err) {
    // The report is still right; the status is saved on a later run.
    console.error("Reconciliation statuses not saved:", err.message);
  }
}

/**
 * Forget the saved statuses, after a file they were worked out from changed
 * or went: the next report works every invoice out again.
 */
export async function forgetSavedStatuses() {
  try {
    await execute("DELETE FROM dbo.TrnInvoiceRecon");
  } catch (err) {
    console.error("Saved reconciliation statuses not cleared:", err.message);
  }
}

/** Status names with their counts and amounts, the usual ones first: what reached the bank for paid invoices, else the invoice with GST. */
export function summary(list) {
  const counts = new Map();
  for (const row of list) {
    const [count, amount] = counts.get(row.Status) ?? [0, 0];
    counts.set(row.Status, [
      count + 1,
      amount +
        cents(row.Settled == null ? row.AmountWithGst : (row.BankAmount ?? 0)),
    ]);
  }
  const rank = (status) => {
    const i = STATUS_ORDER.indexOf(status);
    return i === -1 ? STATUS_ORDER.length : i;
  };
  return [...counts]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([status, [count, amount]]) => ({
      status,
      count,
      amount: amount / 100,
    }));
}

/** One row per bill; the report's "BUSY amount" is the sheet's AMT WITH GST column, which holds no GST. */
const loadInvoices = (where, params) =>
  rows(
    `SELECT BillNo, CONVERT(varchar(10), MIN(InvoiceDate), 23) AS InvoiceDate,
       MIN(Particulars) AS Party, SUM(AmountWithGst) AS Amount
     FROM dbo.TrnDumpInvoiceRow WHERE ${where.join(" AND ")}
     GROUP BY BillNo ORDER BY MIN(InvoiceDate), BillNo`,
    params,
  );

/** The current IRN, payment and bank rows. */
async function loadDocuments() {
  // Deposits are shared between invoices, so every payment and credit is read.
  // shortcut: all current rows are read; limit by period when a year of files makes it slow.
  const [irns, payments, bank] = await Promise.all([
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
  return { irns, payments, bank };
}

/** The sums and bank lines behind one invoice's status; never saved. */
export async function reconciliationWorking(bill) {
  const billNo = searchText(bill);
  if (!billNo) return refused("Choose an invoice.");
  const [invoice] = await loadInvoices([CURRENT, "BillNo = @Bill"], {
    Bill: billNo,
  });
  if (!invoice) return refused("That invoice is not in the uploaded files.");
  const {
    rows: [row],
  } = reconcile({
    invoices: [invoice],
    ...(await loadDocuments()),
    days: await waitDays(),
    working: true,
  });
  return succeeded({
    bill: row.BillNo,
    status: row.Status,
    checks: row.Checks,
    invoiceAmount: row.FkInvoiceAmount,
    tds: row.Tds,
    ...row.Working,
  });
}

/**
 * filters: { from, to, search, status }; dates are invoice dates and at least
 * one of the four is required. Sales returns are left out.
 */
export async function reconciliation(filters = {}) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search).toLowerCase();
  const status = searchText(filters.status);
  if (!from && !to && !search && !status)
    return refused("Choose a date range, a status or some text to search.");

  const where = [CURRENT, "BillNo NOT LIKE 'SR-%'"];
  const params = {};
  if (from) {
    where.push("InvoiceDate >= @From");
    params.From = from;
  }
  if (to) {
    where.push("InvoiceDate <= @To");
    params.To = to;
  }
  const invoices = await loadInvoices(where, params);
  const dateWhere = where.slice(2).join(" AND ") || "1 = 1";
  const closed = await savedClosed(invoices, params, dateWhere);
  const open = invoices.filter((i) => !closed.has(i.BillNo));

  let asOf;
  let fresh = [];
  if (open.length) {
    const documents = await loadDocuments();
    ({ asOf, rows: fresh } = reconcile({
      invoices: open,
      ...documents,
      days: await waitDays(),
    }));
    await saveStatuses(fresh);
  } else {
    const latest = await queryFirst(
      `SELECT CONVERT(varchar(10), MAX(IrnCreatedAt), 23) AS Day
       FROM dbo.TrnDumpGrnRow WHERE ${CURRENT}`,
    );
    asOf = latest?.Day ?? null;
  }

  const byBill = new Map(fresh.map((row) => [row.BillNo, row]));
  const all = invoices.map((invoice, index) => ({
    ...(closed.get(invoice.BillNo) ?? byBill.get(invoice.BillNo)),
    SNo: index + 1,
  }));
  const found = all.filter(
    (row) =>
      !search ||
      [row.BillNo, row.Party, row.IrnId, row.Utrs].some((value) =>
        value?.toLowerCase().includes(search),
      ),
  );
  return succeeded({
    columns: COLUMNS,
    groups: GROUPS,
    today: todayInIndia(),
    asOf,
    counts: summary(found),
    rows: found.filter((row) => !status || row.Status === status),
  });
}
