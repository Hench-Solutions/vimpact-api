// Loads the current rows of the five documents for the reconciliation, and
// stores the finished report so that a run only works out what can have changed.
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import { execute, query, queryFirst } from "../../db/index.js";
import { realDay, searchText } from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";
import {
  COLUMNS,
  GROUPS,
  isSettled,
  mainParty,
  NOT_TRACKED,
  reconcile,
  todayInIndia,
  TRACKED_PARTY,
} from "./build.js";
import { waitDays } from "./settings.js";

/** Statuses in the order the client's summary shows them; others follow. */
const STATUS_ORDER = [
  "Awaiting IRN",
  "IRN Pending",
  "Awaiting payment",
  "Partly paid (UTR Received)",
  "Partly paid (Refer CREDABLE)",
  "Paid, not in bank",
  "Fully paid (UTR Received)",
  "Fully paid (Refer CREDABLE)",
  "Settled by debit note",
  "Fully returned",
  NOT_TRACKED,
];
/** The summary line a status counts in: the client's sheet keeps overdue payments with the waiting ones. */
const lineOf = (status) =>
  status === "Payment Due" ? "Awaiting payment" : status;
/** The columns the summary adds up for each status. */
const SUMMED = [
  "AmountWithGst",
  "ReturnWithGst",
  "NetInvoice",
  "HairCut",
  "Charges",
  "Tds",
  "SetOff",
  "NetPayable",
  "Paid",
  "Outstanding",
  "ToReceive",
  "PaidNoUtr",
];
/** The uploads a stored report was worked out from. */
const FILE_TYPES = ["bank", "grn", "invoice", "payout", "return"];
/** A new version of the code may reconcile differently, so it never reuses an older one's report. */
const CODE_VERSION =
  process.env.VERCEL_GIT_COMMIT_SHA || `started ${Date.now()}`;

/**
 * TrnReconInvoice holds the rows, one column each; the serial number is the
 * page's. Print is what a fully paid row was worked out from.
 */
const SQL_TYPES = {
  text: "nvarchar(max)",
  date: "date",
  money: "decimal(18,2)",
  qty: "decimal(18,3)",
  decimal: "decimal(18,3)",
};
const SAVED = [
  ...COLUMNS.slice(1),
  // PRINT is a T-SQL word, so it goes in brackets.
  { name: "[Print]", kind: "text" },
];
const SAVED_NAMES = SAVED.map((c) => c.name).join(", ");
const SAVED_SHAPE = SAVED.map((c) => `${c.name} ${SQL_TYPES[c.kind]}`).join(
  ", ",
);
const savedSelect = (columns) =>
  columns
    .map((c) =>
      c.kind === "date" ?
        `CONVERT(varchar(10), ${c.name}, 23) AS ${c.name}`
      : c.name,
    )
    .join(", ");
/**
 * Rows cross the network compressed, both ways: column by column this many
 * take seconds from a distant database.
 */
const SAVE_ROWS = `INSERT INTO dbo.TrnReconInvoice (${SAVED_NAMES})
       SELECT ${SAVED_NAMES} FROM OPENJSON(CAST(DECOMPRESS(@Rows) AS nvarchar(max))) WITH (${SAVED_SHAPE})`;
const storedSql = (columns) => `SELECT FilesKey, DayKey, Report,
  COMPRESS((SELECT ${savedSelect(columns)} FROM dbo.TrnReconInvoice ORDER BY InvoiceDate, BillNo FOR JSON PATH, INCLUDE_NULL_VALUES)) AS Data
  FROM dbo.TrnReconReport WHERE ReportId = 1`;
const STORED = storedSql(SAVED);
/** For a page that shows a few columns: packing them all costs the database most. */
const storedOnly = (names) =>
  storedSql(SAVED.filter((c) => names.includes(c.name)));
const STORED_FOR_OUTSTANDING = storedOnly([
  "InvoiceDate",
  "Status",
  "Paid",
  "ToReceive",
]);
const STORED_FOR_RECEIPTS = storedOnly([
  "InvoiceDate",
  "BillNo",
  "Party",
  "Settled",
  "Utrs",
  "Status",
]);
/** SQL Server's nvarchar is UTF-16. */
const pack = (list) => gzipSync(Buffer.from(JSON.stringify(list), "utf16le"));
const unpack = (data) =>
  data ? JSON.parse(gunzipSync(data).toString("utf16le")) : [];
/** No money received yet, so the age still decides the status. */
const UNPAID =
  "BillNo IN (SELECT BillNo FROM dbo.TrnReconInvoice WHERE Settled IS NULL)";

const rows = async (sql, params) => (await query(sql, params)).recordset || [];

const cents = (amount) => Math.round(Number(amount) * 100);

/** Each status with its number of invoices and its sums, in the client's order. */
export function summary(list) {
  const totals = new Map();
  for (const row of list) {
    const line = lineOf(row.Status);
    if (!totals.has(line)) totals.set(line, [0, ...SUMMED.map(() => 0)]);
    const total = totals.get(line);
    total[0] += 1;
    SUMMED.forEach((name, i) => (total[i + 1] += cents(row[name] ?? 0)));
  }
  const rank = (status) => {
    const i = STATUS_ORDER.indexOf(status);
    return i === -1 ? STATUS_ORDER.length : i;
  };
  return [...totals]
    .sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]))
    .map(([status, [count, ...sums]]) => ({
      status,
      count,
      ...Object.fromEntries(SUMMED.map((name, i) => [name, sums[i] / 100])),
    }));
}

/** One row per bill, oldest first. */
const loadInvoices = (where = [], params) =>
  rows(
    `SELECT BillNo, CONVERT(varchar(10), InvoiceDate, 23) AS InvoiceDate,
       Party, PoNumber, DocketNo, Transporter, Quantity, Amount
     FROM dbo.TrnNormInvoice${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
     ORDER BY InvoiceDate, BillNo`,
    params,
  );

/**
 * The current IRN, payment, bank and sales return rows. For unpaid invoices
 * alone: only payment lines that moved nothing and debit notes, and no bank.
 */
async function loadDocuments({ unpaid = false } = {}) {
  // Deposits are shared between invoices, so every payment and credit is read.
  // shortcut: all current rows are read; limit by period when a year of files makes it slow.
  const [irns, payments, bank, returns] = await Promise.all([
    rows(
      `SELECT ReceiptNo AS IrnId, ReceiptStatus AS IrnStatus,
         VendorBillNo AS VendorInvoiceId, PartyInvoiceId AS InvoiceId,
         CONVERT(varchar(10), ReceiptDate, 23) AS IrnDate, InvoiceQuantity,
         ReceivedQuantity, RejectedQuantity, RejectionReason, InvoiceAmount,
         Warehouse AS WarehouseName
       FROM dbo.TrnNormGoodsReceipt ORDER BY DumpId, RowId`,
    ),
    rows(
      `SELECT InvoiceRef AS InvoiceNumber, InvoiceType, InvoiceAmount,
         PartyInvoiceId AS ErpId, TdsAmount, PaymentAmount,
         CONVERT(varchar(10), PaymentDate, 23) AS PaymentDate, UtrNumber,
         Charges AS BankCharges, PaymentRef AS CheckNumber
       FROM dbo.TrnNormPayment${
         unpaid ?
           " WHERE COALESCE(PaymentAmount, 0) = 0 OR InvoiceType = 'CREDIT'"
         : ""
       } ORDER BY DumpId, RowId`,
    ),
    unpaid ?
      []
    : rows(
        `SELECT CONVERT(varchar(10), TxnDate, 23) AS TxnDate, RefNo, Deposit
         FROM dbo.TrnNormBankCredit ORDER BY DumpId, RowId`,
      ),
    rows(
      `SELECT ReturnNo AS BillNo, SaleBillNo, Quantity, Amount,
         CONVERT(varchar(10), ReturnDate, 23) AS ReturnDate
       FROM dbo.TrnNormReturn ORDER BY ReturnDate, RowId`,
    ),
  ]);
  return { irns, payments, bank, returns };
}

/** The last day the IRN report and the bank statement reach; a statement may end on days without entries. */
async function filesUpTo() {
  const [irn, bank] = await Promise.all([
    queryFirst(
      `SELECT CONVERT(varchar(10), MAX(ReceiptDate), 23) AS Day
       FROM dbo.TrnNormGoodsReceipt`,
    ),
    queryFirst(
      `SELECT CONVERT(varchar(10), MAX(PeriodTo), 23) AS Day FROM dbo.TrnDump
       WHERE TypeKey = 'bank' AND IsActive = 1 AND Status = 'completed'`,
    ),
  ]);
  return { asOf: irn?.Day ?? null, bankUpTo: bank?.Day ?? null };
}

/**
 * Names the uploads that count now. Deleted ones stay in the list, so it never
 * returns to an earlier value.
 */
async function filesKey() {
  const uploads = await rows(
    `SELECT DumpId, IsActive FROM dbo.TrnDump
     WHERE Status = 'completed' AND TypeKey IN ('${FILE_TYPES.join("', '")}')
     ORDER BY DumpId`,
  );
  return createHash("sha256")
    .update(JSON.stringify(uploads.map((u) => [u.DumpId, Number(u.IsActive)])))
    .digest("hex");
}

/**
 * The stored report, or null: TrnReconReport says what the rows of
 * TrnReconInvoice were worked out from. Without the tables, or with rows
 * missing, every run works everything out.
 */
async function storedReport(sql = STORED) {
  try {
    // One statement: what the rows came from, and the rows.
    const stored = await queryFirst(sql);
    if (!stored) return null;
    const about = JSON.parse(gunzipSync(Buffer.from(stored.Report, "base64")));
    if (about.code !== CODE_VERSION) return null;
    const list = unpack(stored.Data);
    if (list.length !== about.count) return null;
    return {
      ...about,
      files: stored.FilesKey,
      day: stored.DayKey,
      header: stored.Report,
      rows: list,
    };
  } catch (err) {
    console.error("Stored reconciliation unavailable:", err.message);
    return null;
  }
}

/** A failure leaves the report right; a later run stores it. */
async function save(sql, params) {
  try {
    await execute(`SET XACT_ABORT ON; BEGIN TRAN;\n${sql};\nCOMMIT`, params);
  } catch (err) {
    console.error("Reconciliation not stored:", err.message);
  }
}

/** Replaces everything stored. */
const storeAll = ({ files, day, code, asOf, bankUpTo, rows: list }) =>
  save(
    `DELETE FROM dbo.TrnReconReport WHERE ReportId = 1;
     INSERT INTO dbo.TrnReconReport (ReportId, FilesKey, DayKey, Report)
     VALUES (1, @FilesKey, @DayKey, @Report);
     DELETE FROM dbo.TrnReconInvoice;
     ${SAVE_ROWS}`,
    {
      FilesKey: files,
      DayKey: day,
      Report: gzipSync(
        JSON.stringify({ code, asOf, bankUpTo, count: list.length }),
      ).toString("base64"),
      Rows: pack(list),
    },
  );

/** Replaces the unpaid rows alone, unless another run has stored since. */
const storeUnpaid = (was, day, unpaid) =>
  save(
    `IF EXISTS (SELECT 1 FROM dbo.TrnReconReport WITH (UPDLOCK, HOLDLOCK)
       WHERE ReportId = 1 AND (FilesKey <> @FilesKey OR DayKey <> @WasDay OR Report <> @Header))
       THROW 50001, 'Stored meanwhile', 1;
     UPDATE dbo.TrnReconReport SET DayKey = @DayKey WHERE ReportId = 1;
     DELETE FROM dbo.TrnReconInvoice WHERE Settled IS NULL;
     ${SAVE_ROWS}`,
    {
      FilesKey: was.files,
      WasDay: was.day,
      Header: was.header,
      DayKey: day,
      Rows: pack(unpaid),
    },
  );

/**
 * The same files on another day or with other limits: money received does not
 * change, so those rows stay and only the unpaid ones are read and worked out.
 * Null if the stored rows and the files do not agree.
 */
async function nextDay(kept, { day, days, today }) {
  const [invoices, documents] = await Promise.all([
    loadInvoices([UNPAID]),
    loadDocuments({ unpaid: true }),
  ]);
  const unpaid = reconcile({ invoices, ...documents, days, today });
  const fresh = new Map(unpaid.map((row) => [row.BillNo, row]));
  const list = kept.rows.map((row) =>
    row.Settled === null ? fresh.get(row.BillNo) : row,
  );
  if (list.includes(undefined)) return null;
  await storeUnpaid(kept, day, unpaid);
  return { ...kept, day, rows: list };
}

/**
 * Every invoice's row, oldest first. Same files, day and limits: as stored.
 * Another day or limit: see nextDay. A file added or deleted can change even a
 * settled invoice (a late return, a correction), so all files are read, and
 * fully paid rows stay as stored while their own data is the same. A new
 * version of the code works out all of them.
 * `sql` may read only some columns; rows to work from are read whole.
 */
async function currentReport(sql = STORED) {
  const today = todayInIndia();
  // The key is read before the rows: a file landing meanwhile makes it old.
  const [files, days, found] = await Promise.all([
    filesKey(),
    waitDays(),
    storedReport(sql),
  ]);
  const day = [today, days.irnDays, days.paymentDays].join("|");
  let kept = found;
  if (kept && sql !== STORED && (kept.files !== files || kept.day !== day))
    kept = await storedReport();
  if (kept?.files === files) {
    if (kept.day === day) return kept;
    const next = await nextDay(kept, { day, days, today });
    if (next) return next;
  }

  const [invoices, documents, upTo] = await Promise.all([
    loadInvoices(),
    loadDocuments(),
    filesUpTo(),
  ]);
  const report = {
    files,
    day,
    code: CODE_VERSION,
    ...upTo,
    rows: reconcile({
      invoices,
      ...documents,
      saved: new Map(kept?.rows.map((row) => [row.BillNo, row])),
      days,
      today,
    }),
  };
  await storeAll(report);
  return report;
}

/** What the receipt report shows of every invoice's reconciled row. */
export const reconciledInvoices = async () =>
  (await currentReport(STORED_FOR_RECEIPTS)).rows;

/** After a file is saved: has the report ready before anyone opens it. */
export async function prepareReport() {
  try {
    await currentReport();
  } catch (err) {
    // The next run works it out instead.
    console.error("Reconciliation not prepared:", err.message);
  }
}

/** The main parties in the uploaded invoices, without their locations. */
export async function reconciliationParties() {
  const found = await rows("SELECT DISTINCT Party FROM dbo.TrnNormInvoice");
  const names = new Set(found.map((r) => mainParty(r.Party)).filter(Boolean));
  return succeeded([...names].sort((a, b) => a.localeCompare(b)));
}

/** The sums and bank lines behind one invoice's status; never saved. */
export async function reconciliationWorking(bill) {
  const billNo = searchText(bill);
  if (!billNo) return refused("Choose an invoice.");
  const [invoice] = await loadInvoices(["BillNo = @Bill"], {
    Bill: billNo,
  });
  if (!invoice) return refused("That invoice is not in the uploaded files.");
  const [documents, days] = await Promise.all([loadDocuments(), waitDays()]);
  const [row] = reconcile({
    invoices: [invoice],
    ...documents,
    days,
    working: true,
  });
  return succeeded({
    bill: row.BillNo,
    status: row.Status,
    checks: row.Checks,
    ...Object.fromEntries(
      [...SUMMED, "Financing", "Settled", "FkInvoiceAmount"].map((name) => [
        name,
        row[name],
      ]),
    ),
    ...row.Working,
  });
}

/** Days after its invoice date that money still to come is worth chasing. */
const OVERDUE_DAYS = 60;

/**
 * The dashboard's figures: invoices with money still to come (nothing received,
 * or partly paid) with what is still to be received, held back money included,
 * in all, by status, by age and by invoice month beside what the bank received,
 * and the last date each upload reaches.
 * filters: { from, to }, invoice dates; all invoices without them.
 */
export async function outstanding(filters = {}) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const [report, dates] = await Promise.all([
    currentReport(STORED_FOR_OUTSTANDING),
    queryFirst(
      `SELECT
         (SELECT CONVERT(varchar(10), MAX(InvoiceDate), 23) FROM dbo.TrnNormInvoice) AS Invoice,
         (SELECT CONVERT(varchar(10), MAX(PaymentDate), 23) FROM dbo.TrnNormPayment) AS Payment,
         (SELECT CONVERT(varchar(10), MAX(ReturnDate), 23) FROM dbo.TrnNormReturn) AS SalesReturn`,
    ),
  ]);
  const inRange = report.rows.filter(
    (row) =>
      (!from || row.InvoiceDate >= from) && (!to || row.InvoiceDate <= to),
  );
  // Settled and fully returned invoices await nothing; untracked ones are unknown.
  const open = inRange.filter(
    (row) =>
      !isSettled(row.Status) &&
      row.Status !== "Fully returned" &&
      row.Status !== NOT_TRACKED,
  );
  const total = (list) => ({
    count: list.length,
    amount: list.reduce((sum, row) => sum + cents(row.ToReceive ?? 0), 0) / 100,
  });
  const partly = (row) => row.Status.startsWith("Partly paid");
  const received = (list) =>
    list.reduce((sum, row) => sum + cents(row.Paid ?? 0), 0) / 100;
  const tracked = inRange.filter((row) => row.Status !== NOT_TRACKED);
  const monthOf = (row) => row.InvoiceDate.slice(0, 7);
  const months = [...new Set(tracked.map(monthOf))].sort();
  const lastOverdue = new Date(
    Date.parse(todayInIndia()) - (OVERDUE_DAYS + 1) * 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  const overdueTo = to && to < lastOverdue ? to : lastOverdue;
  return succeeded({
    unpaid: total(open.filter((row) => !partly(row))),
    partlyPaid: total(open.filter(partly)),
    received: received(tracked),
    statuses: summary(open).map(({ status, count, ToReceive }) => ({
      status,
      count,
      amount: ToReceive,
    })),
    months: months.map((month) => {
      const inMonth = (row) => monthOf(row) === month;
      return {
        month,
        invoices: tracked.filter(inMonth).length,
        received: received(tracked.filter(inMonth)),
        pending: total(open.filter(inMonth)).amount,
      };
    }),
    overdue: {
      days: OVERDUE_DAYS,
      to: overdueTo,
      ...total(open.filter((row) => row.InvoiceDate <= overdueTo)),
    },
    party: TRACKED_PARTY,
    from: from ?? inRange[0]?.InvoiceDate ?? null,
    to,
    upTo: {
      invoice: dates?.Invoice ?? null,
      irn: report.asOf,
      payment: dates?.Payment ?? null,
      bank: report.bankUpTo,
      salesReturn: dates?.SalesReturn ?? null,
    },
  });
}

/**
 * filters: { from, to, search, status, party }; dates are invoice dates and at
 * least one of the five is required. Sales returns are left out.
 */
/**
 * The report's rows for what was asked, numbered within the dates: { report,
 * found, status }, or null when nothing was asked. keep narrows the report
 * before anything else sees it.
 */
async function pickedRows(filters, searched, keep = () => true) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search).toLowerCase();
  const status = searchText(filters.status);
  const party = searchText(filters.party);
  if (!from && !to && !search && !status && !party) return null;

  const report = await currentReport();
  const found = report.rows
    .filter(
      (row) =>
        keep(row) &&
        (!from || row.InvoiceDate >= from) &&
        (!to || row.InvoiceDate <= to),
    )
    .map(({ Print: _, ...row }, index) => ({ ...row, SNo: index + 1 }))
    .filter(
      (row) =>
        (!party || mainParty(row.Party) === party) &&
        (!search ||
          searched.some((name) => row[name]?.toLowerCase().includes(search))),
    );
  return { report, found, status };
}

const NOTHING_ASKED =
  "Choose a date range, a party, a status or some text to search.";

const SEARCHED = ["BillNo", "Party", "IrnId", "Utrs", "PoNumber", "DocketNo"];

export async function reconciliation(filters = {}) {
  const picked = await pickedRows(filters, SEARCHED);
  if (!picked) return refused(NOTHING_ASKED);
  const { report, found, status } = picked;
  return succeeded({
    columns: COLUMNS,
    groups: GROUPS,
    today: todayInIndia(),
    asOf: report.asOf,
    bankUpTo: report.bankUpTo,
    counts: summary(found),
    // "Awaiting payment" opens all its line counts; "Payment Due" only the overdue.
    rows: found.filter(
      (row) => !status || [row.Status, lineOf(row.Status)].includes(status),
    ),
  });
}

/** What the operational team follows up: the overdue IRNs and payments. */
const FOLLOW_UP = ["IRN Pending", "Payment Due"];
/** All they see of an invoice. Nothing about money received may be added. */
const SHOWN = new Set([
  "SNo",
  "InvoiceDate",
  "BillNo",
  "AmountWithGst",
  "Party",
  "PoNumber",
  "DocketNo",
  "Transporter",
  "IrnId",
  "IrnStatus",
  "IrnDate",
  "Warehouse",
  "InvoiceQty",
  "ReceivedQty",
  "RejectedQty",
  "RejectionReason",
  "IrnAmount",
  "Status",
  "Outstanding",
]);
const SHOWN_COLUMNS = COLUMNS.filter((c) => SHOWN.has(c.name));
const SHOWN_GROUPS = GROUPS.filter(([, first]) => SHOWN.has(first));
const SHOWN_SUMS = ["AmountWithGst", "Outstanding"];

/**
 * The reconciliation cut down for the operational team: the same shape, only
 * overdue invoices, and no payment, bank or return figures.
 */
export async function operationalReport(filters = {}) {
  const picked = await pickedRows(
    filters,
    SEARCHED.filter((name) => SHOWN.has(name)),
    (row) => FOLLOW_UP.includes(row.Status),
  );
  if (!picked) return refused(NOTHING_ASKED);
  const { report, found, status } = picked;
  return succeeded({
    limited: true,
    columns: SHOWN_COLUMNS,
    groups: SHOWN_GROUPS,
    asOf: report.asOf,
    // A line for each, even at zero, and never the other sums.
    counts: FOLLOW_UP.map((line) => {
      const list = found.filter((row) => row.Status === line);
      return {
        status: line,
        count: list.length,
        ...Object.fromEntries(
          SHOWN_SUMS.map((name) => [
            name,
            list.reduce((sum, row) => sum + cents(row[name] ?? 0), 0) / 100,
          ]),
        ),
      };
    }),
    rows: found
      .filter((row) => !status || row.Status === status)
      .map((row) =>
        Object.fromEntries(
          SHOWN_COLUMNS.map(({ name }) => [name, row[name] ?? null]),
        ),
      ),
  });
}
