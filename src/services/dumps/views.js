// Reading upload history and the rows of one upload.
import { query, queryFirst } from "../../db/index.js";
import {
  likePattern,
  paging,
  realDay,
  searchText,
  sortOrder,
  startOfDay,
  viewerOffset,
} from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";
import { getStorage } from "../storage/index.js";
import { fillFrom, fillReceipts, loadPaid } from "./receipts.js";
import { DUMP_TYPES, readyType } from "./types.js";
import { dumpId, SAVE_BROKE, STALE_SECONDS } from "./uploads.js";

/** The upload link has expired well before this. */
const ABANDONED_SECONDS = 15 * 60;
const NOT_FOUND = "Upload not found.";
const STOPPED = "Processing stopped before it finished. Press Retry.";

/** The database clock decides what is stuck, so every computer agrees. */
const DUMP_COLUMNS = `
  d.DumpId, d.TypeKey, d.FileName, d.FileSize, d.Status, d.ErrorMessage,
  d.RowTotal, CONVERT(varchar(10), d.PeriodFrom, 23) AS PeriodFrom,
  CONVERT(varchar(10), d.PeriodTo, 23) AS PeriodTo, d.AccountLast4,
  d.OpeningBalance, d.ClosingBalance, d.UploadedAt, u.Name AS UploadedByName,
  CASE
    WHEN d.Status = 'processing' AND d.ProcessingStartedAt < DATEADD(second, -${STALE_SECONDS}, GETDATE()) THEN 'stopped'
    WHEN d.Status = 'uploading' AND d.UploadedAt < DATEADD(second, -${ABANDONED_SECONDS}, GETDATE()) THEN 'unfinished'
  END AS Stale`;

const DUMP_FROM = `
  FROM dbo.TrnDump d
  JOIN dbo.MstUser u ON u.UserId = d.UploadedBy`;

const money = (value) => (value == null ? null : Number(value));

function toDump(row, canDelete) {
  const status =
    row.Stale === "stopped" ? "failed"
    : row.Stale === "unfinished" ? "unfinished"
    : row.Status;
  return {
    dumpId: row.DumpId,
    typeKey: row.TypeKey,
    typeLabel: DUMP_TYPES[row.TypeKey]?.label ?? row.TypeKey,
    fileName: row.FileName,
    fileSize: row.FileSize,
    status,
    // A fault in the file fails the same way every time; these may not.
    canRetry:
      status === "unfinished" ||
      row.Stale === "stopped" ||
      (status === "failed" && row.ErrorMessage === SAVE_BROKE),
    error:
      row.Stale === "stopped" ? STOPPED
      : status === "failed" ? row.ErrorMessage
      : null,
    rowCount: row.RowTotal,
    periodFrom: row.PeriodFrom,
    periodTo: row.PeriodTo,
    accountLast4: row.AccountLast4,
    openingBalance: money(row.OpeningBalance),
    closingBalance: money(row.ClosingBalance),
    uploadedAt: row.UploadedAt,
    uploadedBy: row.UploadedByName,
    canDelete,
  };
}

export const listTypes = () =>
  succeeded(
    Object.entries(DUMP_TYPES).map(([key, type]) => ({
      key,
      label: type.label,
      available: !!type.columns,
      note: type.unavailable ?? null,
      // The browser checks a file's headings before sending it.
      headings: type.columns?.map((c) => c.heading) ?? [],
      optional:
        type.columns?.filter((c) => c.optional).map((c) => c.heading) ?? [],
      columns: type.columns ? viewColumns(type) : [],
      looseHeadings: !!type.looseHeadings,
    })),
  );

/** The upload history's headings that sort. */
const SORTABLE_DUMPS = {
  id: "d.DumpId",
  file: "d.FileName",
  type: "d.TypeKey",
  period: "d.PeriodFrom",
  uploaded: "d.UploadedAt",
  status: "d.Status",
};

/** One page of uploads, newest first. filters: { page, pageSize, type, search, from, to, tz, sort, dir } */
export async function listDumps(filters = {}, canDelete = false) {
  const { page, pageSize } = paging(filters);
  const offset = viewerOffset(filters.tz);
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const search = searchText(filters.search);

  // Only fixed text is added to the SQL; every value is a parameter.
  const where = ["d.IsActive = 1"];
  const params = {};
  if (readyType(filters.type)) {
    where.push("d.TypeKey = @TypeKey");
    params.TypeKey = filters.type;
  }
  if (from) {
    where.push("d.UploadedAt >= @From");
    params.From = startOfDay(from, offset);
  }
  if (to) {
    where.push("d.UploadedAt < @Before");
    params.Before = startOfDay(to, offset, 1);
  }
  if (search) {
    where.push(
      "(d.FileName LIKE @Search ESCAPE '!' OR u.Name LIKE @Search ESCAPE '!')",
    );
    params.Search = likePattern(search);
  }
  const condition = `WHERE ${where.join(" AND ")}`;

  const [count, result] = await Promise.all([
    queryFirst(`SELECT COUNT(*) AS Cnt ${DUMP_FROM} ${condition}`, params),
    query(
      `SELECT ${DUMP_COLUMNS} ${DUMP_FROM} ${condition}
       ORDER BY ${sortOrder(filters, SORTABLE_DUMPS, "d.DumpId") ?? "d.DumpId DESC"}
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
      { ...params, Skip: (page - 1) * pageSize, Take: pageSize },
    ),
  ]);
  return succeeded({
    items: await addRecordCounts(
      (result.recordset || []).map((row) => toDump(row, canDelete)),
    ),
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
  });
}

/**
 * Adds how many records each upload holds and what they are called. A row is
 * one record, except in a voucher file, where rows are the vouchers' lines.
 */
async function addRecordCounts(dumps) {
  const counts = new Map();
  const typeKeys = new Set(
    dumps
      .filter((d) => d.status === "completed" && readyType(d.typeKey)?.vouchers)
      .map((d) => d.typeKey),
  );
  await Promise.all(
    [...typeKeys].map(async (typeKey) => {
      const { table, key } = readyType(typeKey);
      const ids = dumps
        .filter((d) => d.typeKey === typeKey)
        .map((d) => d.dumpId);
      const { recordset } = await query(
        `SELECT DumpId, COUNT(*) AS Cnt FROM (
           SELECT DumpId FROM dbo.${table}
           WHERE DumpId IN (${ids.map((_, i) => `@d${i}`).join(", ")})
           GROUP BY DumpId, ${key.join(", ")}
         ) g GROUP BY DumpId`,
        Object.fromEntries(ids.map((id, i) => [`d${i}`, id])),
      );
      for (const row of recordset) counts.set(row.DumpId, Number(row.Cnt));
    }),
  );
  return dumps.map((d) => {
    const type = readyType(d.typeKey);
    const recordCount =
      type?.vouchers ? (counts.get(d.dumpId) ?? null) : d.rowCount;
    return {
      ...d,
      recordCount,
      recordName: type?.records[recordCount === 1 ? 0 : 1] ?? null,
    };
  });
}

async function findDump(value) {
  const id = dumpId(value);
  if (id === null) return null;
  return queryFirst(
    `SELECT ${DUMP_COLUMNS}, d.FilePath ${DUMP_FROM}
     WHERE d.IsActive = 1 AND d.DumpId = @DumpId`,
    { DumpId: id },
  );
}

/** What the page needs to head the rows table. */
const columnsOf = (type) =>
  type.columns.map(({ name, heading, kind }) => ({
    name,
    heading: heading.replace("Amoiunt", "Amount"),
    kind: type.filled?.[name] ?? kind,
    // Filled in after the page is read, so the database cannot order by it.
    ...(type.filled?.[name] && { sortable: false }),
  }));

const columnOf = (type, name) => type.columns.find((c) => c.name === name);

/** The columns of the usual view: one row per invoice where a type has that. */
function viewColumns(type) {
  const { group } = type;
  if (!group) return columnsOf(type);
  const pick = (name) => {
    const { heading, kind } = columnOf(type, name);
    return { name, heading, kind };
  };
  return [
    pick(group.key),
    ...group.header.map(pick),
    { name: "ItemCount", heading: "Items", kind: "qty" },
    ...group.sums.map(pick),
  ];
}

export async function getDump(value, canDelete = false) {
  const row = await findDump(value);
  if (!row) return refused(NOT_FOUND);
  const found = toDump(row, canDelete);
  if (found.status !== "completed")
    return succeeded((await addRecordCounts([found]))[0]);
  const type = readyType(found.typeKey);
  const [[dump], counts] = await Promise.all([
    addRecordCounts([found]),
    // Its rows a later upload replaced, and older rows it replaced.
    queryFirst(
      `SELECT
         (SELECT COUNT(*) FROM dbo.${type.table} WHERE DumpId = @DumpId AND IsActive = 0) AS ReplacedRows,
         (SELECT COUNT(*) FROM dbo.${type.table} WHERE ReplacedBy = @DumpId) AS ReplacedOlder`,
      { DumpId: found.dumpId },
    ),
  ]);
  return succeeded({
    ...dump,
    columns: viewColumns(type),
    grouped: !!type.group,
    filledDownload: !!type.filled,
    replacedRows: Number(counts?.ReplacedRows || 0),
    replacedOlder: Number(counts?.ReplacedOlder || 0),
  });
}

/** Dates leave the database as text, so no time zone can move them. */
function selectColumn({ name, kind }, value = name) {
  if (kind === "date" || kind === "bankdate")
    return `CONVERT(varchar(10), ${value}, 23) AS ${name}`;
  if (kind === "datetime")
    return `CONVERT(varchar(19), ${value}, 120) AS ${name}`;
  return `${value} AS ${name}`;
}

/** One row per invoice of each upload: its details, item count and totals. */
function groupedSelect(type) {
  const { group } = type;
  return [
    "DumpId",
    group.key,
    ...group.header.map((name) =>
      selectColumn(columnOf(type, name), `MIN(${name})`),
    ),
    "COUNT(*) AS ItemCount",
    ...group.sums.map((name) => `SUM(${name}) AS ${name}`),
    "MAX(ReplacedBy) AS ReplacedBy",
  ].join(", ");
}

/** A rows table's headings that sort, each with its SQL. */
function sortableRows(type, grouped) {
  const value = ({ name, kind }, sql = name) =>
    kind === "text" || kind === "long" ? `NULLIF(${sql}, '')` : sql;
  // Our invoice numbers: by length first, so VIJ/9 comes before VIJ/10.
  const invoiceNo =
    type.table === "TrnDumpInvoiceRow" ?
      { BillNo: ["LEN(BillNo)", "BillNo"] }
    : {};
  if (!grouped)
    return {
      ...Object.fromEntries([
        ["DumpId", "DumpId"],
        ["ExcelRow", "ExcelRow"],
        ...type.columns
          .filter((c) => !type.filled?.[c.name])
          .map((c) => [c.name, value(c)]),
      ]),
      ...invoiceNo,
    };
  const { key, header, sums } = type.group;
  const columns = Object.fromEntries([
    ["DumpId", "DumpId"],
    [key, key],
    ["ItemCount", "COUNT(*)"],
    ...header.map((n) => [n, value(columnOf(type, n), `MIN(${n})`)]),
    ...sums.map((n) => [n, `SUM(${n})`]),
  ]);
  return { ...columns, ...invoiceNo };
}

/** The SQL for one page of rows, or of invoices when `grouped`. */
function rowsSql(type, where, params, filters, { grouped, latestFirst }) {
  const search = searchText(filters.search);
  if (search) {
    where.push(
      `(${type.search.map((name) => `${name} LIKE @Search ESCAPE '!'`).join(" OR ")})`,
    );
    params.Search = likePattern(search);
  }
  const from = `FROM dbo.${type.table} WHERE ${where.join(" AND ")}`;
  const groupBy = grouped ? `GROUP BY DumpId, ${type.group.key}` : "";
  const date = type.periodColumn;
  const chosen = sortOrder(
    filters,
    sortableRows(type, grouped),
    grouped ? "MIN(RowId)" : "RowId",
  );
  const order =
    chosen ? chosen
    : grouped ?
      latestFirst && date ?
        `MIN(${date}) DESC, MIN(RowId) DESC`
      : "MIN(RowId)"
    : latestFirst && date ? `${date} DESC, RowId DESC`
    : latestFirst ? "RowId DESC"
    : "RowId";
  const columns =
    grouped ?
      groupedSelect(type)
    : `RowId, DumpId, ExcelRow, ReplacedBy, ${type.columns.map((c) => selectColumn(c)).join(", ")}`;
  return {
    count:
      grouped ?
        `SELECT COUNT(*) AS Cnt FROM (SELECT 1 AS One ${from} ${groupBy}) g`
      : `SELECT COUNT(*) AS Cnt ${from}`,
    rows: (more = "") => `SELECT ${columns}${more} ${from} ${groupBy}
       ORDER BY ${order}
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
  };
}

const rowsColumns = (type, grouped) =>
  grouped || type.filled ? viewColumns(type) : columnsOf(type);

/**
 * One page of rows, or of invoices when `grouped`. Only fixed text is added to
 * the SQL; every value is a parameter.
 */
async function pageOfRows(type, where, params, filters, how) {
  const { grouped } = how;
  const { page, pageSize } = paging(filters);
  const sql = rowsSql(type, where, params, filters, how);
  const [count, result] = await Promise.all([
    queryFirst(sql.count, params),
    query(sql.rows(), {
      ...params,
      Skip: (page - 1) * pageSize,
      Take: pageSize,
    }),
  ]);
  if (type.filled) await fillReceipts(result.recordset || []);
  return succeeded({
    columns: rowsColumns(type, grouped),
    grouped,
    items: result.recordset || [],
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
  });
}

/**
 * One page of an upload's rows; for invoices, one row per invoice unless
 * `bill` asks for one invoice's items. Only a completed upload has rows.
 */
export async function listRows(value, filters = {}) {
  const dump = await findDump(value);
  if (!dump) return refused(NOT_FOUND);
  if (dump.Status !== "completed")
    return refused("This upload has no saved rows.");
  const type = readyType(dump.TypeKey);
  const where = ["DumpId = @DumpId"];
  const params = { DumpId: dump.DumpId };
  const bill = typeof filters.bill === "string" ? filters.bill : null;
  if (type.group && bill !== null) {
    where.push(`${type.group.key} = @Key`);
    params.Key = bill;
  }
  return pageOfRows(type, where, params, filters, {
    grouped: !!type.group && bill === null,
    latestFirst: false,
  });
}

const LAST_DAY = "9999-12-31";

/** The day after "YYYY-MM-DD", so a date-and-time column includes the whole last day. */
const dayAfter = (day) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);

/** Rows of a document from the search list: current rows of uploads that count, between the dates. */
function recordFilter(type, filters) {
  const where = [
    "IsActive = 1",
    "DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')",
  ];
  const params = {};
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  if (type.periodColumn && from) {
    where.push(`${type.periodColumn} >= @From`);
    params.From = from;
  }
  // The last day a date can be has no day after it, and needs no upper bound.
  if (type.periodColumn && to && to < LAST_DAY) {
    where.push(`${type.periodColumn} < @Before`);
    params.Before = dayAfter(to);
  }
  return { where, params };
}

/** Rows of each document shown when searching all of them at once. */
const ALL_PREVIEW_ROWS = 5;

/**
 * Current rows of one document type across every upload that counts, newest
 * first: replaced rows and rows of deleted or unfinished uploads are left out.
 * filters: { type, search, from, to, page, pageSize }; dates are the document's
 * own. type "all" searches every document at once: { documents: [{ key,
 * label, total, first rows }] }.
 */
export async function listRecords(filters = {}) {
  if (filters.type === "all") return listAllRecords(filters);
  const type = readyType(filters.type);
  if (!type) return refused("Choose a document.");
  const { where, params } = recordFilter(type, filters);
  return pageOfRows(type, where, params, filters, {
    grouped: !!type.group,
    latestFirst: true,
  });
}

/** Trips to the database the search of all documents is shared over. */
const ALL_TRIPS = 3;

async function listAllRecords(filters) {
  const ready = Object.keys(DUMP_TYPES).filter((key) => readyType(key));
  const params = { Skip: 0, Take: ALL_PREVIEW_ROWS };
  // Each document's first rows carry its total, so one SELECT serves both.
  const asked = ready.map((key) => {
    const type = readyType(key);
    const grouped = !!type.group;
    const { where, params: own } = recordFilter(type, filters);
    const sql = rowsSql(
      type,
      where,
      own,
      { search: filters.search },
      {
        grouped,
        latestFirst: true,
      },
    );
    Object.assign(params, own);
    return {
      key,
      type,
      grouped,
      sql: sql.rows(", COUNT(*) OVER() AS AllRows"),
    };
  });
  const trips = Array.from({ length: ALL_TRIPS }, (_, i) =>
    asked.filter((_, j) => j % ALL_TRIPS === i),
  );
  await Promise.all(
    trips.map(async (trip) => {
      const { recordsets } = await query(
        trip.map((one) => one.sql).join(";\n"),
        params,
      );
      trip.forEach((one, i) => {
        one.total = Number(recordsets[i][0]?.AllRows || 0);
        one.items = recordsets[i].map(({ AllRows: _, ...row }) => row);
      });
      await Promise.all(
        trip
          .filter((one) => one.type.filled)
          .map((one) => fillReceipts(one.items)),
      );
    }),
  );
  return succeeded({
    documents: asked.map(({ key, type, grouped, items, total }) => ({
      key,
      label: type.label,
      columns: rowsColumns(type, grouped),
      grouped,
      items,
      total,
    })),
  });
}

/** Every row of a receipt voucher upload, filled, for the Excel download. */
export async function filledRows(value) {
  const dump = await findDump(value);
  const type = dump && readyType(dump.TypeKey);
  if (!type?.filled || dump.Status !== "completed") return refused(NOT_FOUND);
  const [{ recordset }, paid] = await Promise.all([
    query(
      `SELECT RowId, DumpId, ExcelRow, ${type.columns.map((c) => selectColumn(c)).join(", ")}
       FROM dbo.${type.table} WHERE DumpId = @DumpId ORDER BY RowId`,
      { DumpId: dump.DumpId },
    ),
    loadPaid(),
  ]);
  // These are every line of the upload, so they need not be read again.
  fillFrom(recordset, recordset, [dump.DumpId], paid);
  // The file keeps the template's own headings, so it can be uploaded again.
  const columns = columnsOf(type).map((column, i) => ({
    ...column,
    heading: type.columns[i].heading,
  }));
  return succeeded({ columns, rows: recordset });
}

/** A short-lived link to the original file. */
export async function fileLink(value) {
  const row = await findDump(value);
  if (!row || row.Status === "uploading") return refused(NOT_FOUND);
  const url = await getStorage().dumpDownloadUrl(row.FilePath, row.FileName);
  return succeeded({ url });
}
