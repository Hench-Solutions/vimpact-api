// Reading upload history and the rows of one upload.
import { query, queryFirst } from "../../db/index.js";
import {
  likePattern,
  paging,
  realDay,
  searchText,
  startOfDay,
  viewerOffset,
} from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";
import { getStorage } from "../storage/index.js";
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
    })),
  );

/** One page of uploads, newest first. filters: { page, pageSize, type, search, from, to, tz } */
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
       ORDER BY d.DumpId DESC
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
      { ...params, Skip: (page - 1) * pageSize, Take: pageSize },
    ),
  ]);
  return succeeded({
    items: (result.recordset || []).map((row) => toDump(row, canDelete)),
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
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
  type.columns.map(({ name, heading, kind }) => ({ name, heading, kind }));

export async function getDump(value, canDelete = false) {
  const row = await findDump(value);
  if (!row) return refused(NOT_FOUND);
  const dump = toDump(row, canDelete);
  if (dump.status !== "completed") return succeeded(dump);
  const type = readyType(dump.typeKey);
  // Its rows a later upload replaced, and older rows it replaced.
  const counts = await queryFirst(
    `SELECT
       (SELECT COUNT(*) FROM dbo.${type.table} WHERE DumpId = @DumpId AND IsActive = 0) AS ReplacedRows,
       (SELECT COUNT(*) FROM dbo.${type.table} WHERE ReplacedBy = @DumpId) AS ReplacedOlder`,
    { DumpId: dump.dumpId },
  );
  return succeeded({
    ...dump,
    columns: columnsOf(type),
    replacedRows: Number(counts?.ReplacedRows || 0),
    replacedOlder: Number(counts?.ReplacedOlder || 0),
  });
}

/** Dates leave the database as text, so no time zone can move them. */
function selectColumn({ name, kind }) {
  if (kind === "date" || kind === "bankdate")
    return `CONVERT(varchar(10), ${name}, 23) AS ${name}`;
  if (kind === "datetime")
    return `CONVERT(varchar(19), ${name}, 120) AS ${name}`;
  return name;
}

/** One page of an upload's rows. Only a completed upload has rows to show. */
export async function listRows(value, filters = {}) {
  const dump = await findDump(value);
  if (!dump) return refused(NOT_FOUND);
  if (dump.Status !== "completed")
    return refused("This upload has no saved rows.");
  const type = readyType(dump.TypeKey);
  const { page, pageSize } = paging(filters);
  const search = searchText(filters.search);

  const where = ["DumpId = @DumpId"];
  const params = { DumpId: dump.DumpId };
  if (search) {
    where.push(
      `(${type.search.map((name) => `${name} LIKE @Search ESCAPE '!'`).join(" OR ")})`,
    );
    params.Search = likePattern(search);
  }
  const from = `FROM dbo.${type.table} WHERE ${where.join(" AND ")}`;

  const [count, result] = await Promise.all([
    queryFirst(`SELECT COUNT(*) AS Cnt ${from}`, params),
    query(
      `SELECT RowId, ExcelRow, ReplacedBy, ${type.columns.map(selectColumn).join(", ")} ${from}
       ORDER BY RowId
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
      { ...params, Skip: (page - 1) * pageSize, Take: pageSize },
    ),
  ]);
  return succeeded({
    columns: columnsOf(type),
    items: result.recordset || [],
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
  });
}

/** A short-lived link to the original file. */
export async function fileLink(value) {
  const row = await findDump(value);
  if (!row || row.Status === "uploading") return refused(NOT_FOUND);
  const url = await getStorage().dumpDownloadUrl(row.FilePath, row.FileName);
  return succeeded({ url });
}
