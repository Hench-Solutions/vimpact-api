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
  mainParty,
  reconcile,
  todayInIndia,
} from "./build.js";
import { waitDays } from "./settings.js";

/** Rows of uploads that count; a later upload's rows replace older ones. */
const CURRENT =
  "IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')";
/** Invoices only: the sales file lists returns too, as SR- vouchers. */
const NOT_RETURN = [CURRENT, "BillNo NOT LIKE 'SR-%'"];
/** Statuses in the order the client's summary shows them; others follow. */
const STATUS_ORDER = [
  "Awaiting IRN",
  "IRN Pending",
  "Awaiting payment",
  "Partly paid (UTR Received)",
  "Partly paid (UTR Awaited)",
  "Paid, not in bank",
  "Fully paid (UTR Awaited)",
  "Fully paid (UTR Received)",
  "Not a Flipkart invoice",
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
const SAVED_SELECT = SAVED.map((c) =>
  c.kind === "date" ?
    `CONVERT(varchar(10), ${c.name}, 23) AS ${c.name}`
  : c.name,
).join(", ");
/**
 * Rows cross the network compressed, both ways: column by column this many
 * take seconds from a distant database.
 */
const SAVE_ROWS = `INSERT INTO dbo.TrnReconInvoice (${SAVED_NAMES})
       SELECT ${SAVED_NAMES} FROM OPENJSON(CAST(DECOMPRESS(@Rows) AS nvarchar(max))) WITH (${SAVED_SHAPE})`;
const STORED = `SELECT FilesKey, DayKey, Report,
  COMPRESS((SELECT ${SAVED_SELECT} FROM dbo.TrnReconInvoice ORDER BY InvoiceDate, BillNo FOR JSON PATH, INCLUDE_NULL_VALUES)) AS Data
  FROM dbo.TrnReconReport WHERE ReportId = 1`;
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

/** One row per bill. Sales returns are their own document, so their SR- lines here are left out. */
const loadInvoices = (where, params) =>
  rows(
    `SELECT BillNo, CONVERT(varchar(10), MIN(InvoiceDate), 23) AS InvoiceDate,
       MIN(Particulars) AS Party, MIN(PoNumber) AS PoNumber,
       MIN(DocketNo) AS DocketNo, MIN(Transporter) AS Transporter,
       SUM(Quantity) AS Quantity, SUM(Amount) AS Amount
     FROM dbo.TrnDumpInvoiceRow WHERE ${where.join(" AND ")}
     GROUP BY BillNo ORDER BY MIN(InvoiceDate), BillNo`,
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
      `SELECT IrnId, IrnStatus, VendorInvoiceId, InvoiceId,
         CONVERT(varchar(10), IrnCreatedAt, 23) AS IrnDate, InvoiceQuantity,
         ReceivedQuantity, RejectedQuantity, RejectionReason, InvoiceAmount, WarehouseName
       FROM dbo.TrnDumpGrnRow WHERE ${CURRENT}`,
    ),
    rows(
      `SELECT InvoiceNumber, InvoiceType, InvoiceAmount, ErpId, TdsAmount,
         PaymentAmount, CONVERT(varchar(10), PaymentDate, 23) AS PaymentDate,
         UtrNumber, BankCharges, CheckNumber
       FROM dbo.TrnDumpPayoutRow WHERE ${CURRENT}${
         unpaid ?
           " AND (COALESCE(PaymentAmount, 0) = 0 OR InvoiceType = 'CREDIT')"
         : ""
       }`,
    ),
    unpaid ?
      []
    : rows(
        `SELECT CONVERT(varchar(10), TxnDate, 23) AS TxnDate, RefNo, Deposit
         FROM dbo.TrnDumpBankRow WHERE ${CURRENT} AND Deposit > 0`,
      ),
    rows(
      `SELECT BillNo, SaleBillNo, Quantity, Amount,
         CONVERT(varchar(10), ReturnDate, 23) AS ReturnDate
       FROM dbo.TrnDumpReturnRow WHERE ${CURRENT} ORDER BY ReturnDate, RowId`,
    ),
  ]);
  return { irns, payments, bank, returns };
}

/** The last day the IRN report and the bank statement reach; a statement may end on days without entries. */
async function filesUpTo() {
  const [irn, bank] = await Promise.all([
    queryFirst(
      `SELECT CONVERT(varchar(10), MAX(IrnCreatedAt), 23) AS Day
       FROM dbo.TrnDumpGrnRow WHERE ${CURRENT}`,
    ),
    queryFirst(
      `SELECT CONVERT(varchar(10), MAX(PeriodTo), 23) AS Day FROM dbo.TrnDump
       WHERE DumpId IN (SELECT DumpId FROM dbo.TrnDumpBankRow WHERE ${CURRENT})`,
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
async function storedReport() {
  try {
    // One statement: what the rows came from, and the rows.
    const stored = await queryFirst(STORED);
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
    loadInvoices([...NOT_RETURN, UNPAID]),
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
 */
async function currentReport() {
  const today = todayInIndia();
  // The key is read before the rows: a file landing meanwhile makes it old.
  const [files, days, kept] = await Promise.all([
    filesKey(),
    waitDays(),
    storedReport(),
  ]);
  const day = [today, days.irnDays, days.paymentDays].join("|");
  if (kept?.files === files) {
    if (kept.day === day) return kept;
    const next = await nextDay(kept, { day, days, today });
    if (next) return next;
  }

  const [invoices, documents, upTo] = await Promise.all([
    loadInvoices(NOT_RETURN),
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
  const found = await rows(
    `SELECT DISTINCT Particulars AS Party
     FROM dbo.TrnDumpInvoiceRow WHERE ${NOT_RETURN.join(" AND ")}`,
  );
  const names = new Set(found.map((r) => mainParty(r.Party)).filter(Boolean));
  return succeeded([...names].sort((a, b) => a.localeCompare(b)));
}

/** The sums and bank lines behind one invoice's status; never saved. */
export async function reconciliationWorking(bill) {
  const billNo = searchText(bill);
  if (!billNo) return refused("Choose an invoice.");
  const [invoice] = await loadInvoices([CURRENT, "BillNo = @Bill"], {
    Bill: billNo,
  });
  if (!invoice) return refused("That invoice is not in the uploaded files.");
  const [row] = reconcile({
    invoices: [invoice],
    ...(await loadDocuments()),
    days: await waitDays(),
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

/**
 * filters: { from, to, search, status, party }; dates are invoice dates and at
 * least one of the five is required. Sales returns are left out.
 */
export async function reconciliation(filters = {}) {
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search).toLowerCase();
  const status = searchText(filters.status);
  const party = searchText(filters.party);
  if (!from && !to && !search && !status && !party)
    return refused(
      "Choose a date range, a party, a status or some text to search.",
    );

  const report = await currentReport();
  const all = report.rows
    .filter(
      (row) =>
        (!from || row.InvoiceDate >= from) && (!to || row.InvoiceDate <= to),
    )
    .map(({ Print: _, ...row }, index) => ({ ...row, SNo: index + 1 }));
  const found = all.filter(
    (row) =>
      (!party || mainParty(row.Party) === party) &&
      (!search ||
        [
          row.BillNo,
          row.Party,
          row.IrnId,
          row.Utrs,
          row.PoNumber,
          row.DocketNo,
        ].some((value) => value?.toLowerCase().includes(search))),
  );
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
