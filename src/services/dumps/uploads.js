// Uploading a data file: reserve it, let the browser send it to storage, then
// check and save it in the background. Rows are hidden until the whole upload is
// marked completed, because a transaction cannot span the separate inserts.
import { createHash, randomUUID } from "node:crypto";

import { bulkInsert, execute, queryFirst } from "../../db/index.js";
import { MSG_DELETED, MSG_SAVED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { recheckPasses } from "../gatePass/verify.js";
import { forgetSavedStatuses } from "../reconciliation/report.js";
import { getStorage } from "../storage/index.js";
import {
  DumpFileError,
  MAX_FILE_BYTES,
  MAX_XLS_BYTES,
  readDump,
  XLS_TOO_BIG,
} from "./readDump.js";
import { isTypeKey, readyType } from "./types.js";

const CONTENT_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
};
const MAX_NAME = 260;
const MAX_ERROR = 2000;
/** Well above the longest a Vercel function may run, so the worker is gone. */
export const STALE_SECONDS = 180;
/** The one failure where trying the same file again can help. */
export const SAVE_BROKE =
  "Something went wrong while saving. No rows were saved. Press Retry.";

const TOO_BIG = "The file is larger than 20 MB.";
const NOT_FOUND = "Upload not found.";

/** SQL Server's codes for a unique index or constraint. */
const isDuplicate = (err) => err.number === 2601 || err.number === 2627;

/** A whole number, or its digits. Number() alone would make true or ["1"] into 1. */
export const dumpId = (value) => {
  const id =
    typeof value === "number" ? value
    : typeof value === "string" && /^\d+$/.test(value) ? Number(value)
    : NaN;
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
};

const findDump = (id) =>
  id === null ? null : (
    queryFirst(
      `SELECT DumpId, TypeKey, FilePath, Status FROM dbo.TrnDump
       WHERE DumpId = @DumpId AND IsActive = 1`,
      { DumpId: id },
    )
  );

/** Reserves an upload and returns a link the browser sends the file to. */
export async function initiateUpload(
  userId,
  { TypeKey, FileName, Size, FileHash },
) {
  if (!isTypeKey(TypeKey)) return refused("Choose a file type.");
  if (!readyType(TypeKey))
    return refused("This file type is not supported yet.");
  if (typeof FileName !== "string" || !FileName.trim())
    return refused("A file name is required.");
  const name = FileName.trim();
  if (name.length > MAX_NAME)
    return refused(`The file name can be at most ${MAX_NAME} characters.`);
  const extension = /\.(xlsx|xls)$/i.exec(name)?.[1].toLowerCase();
  if (!extension) return refused("Choose an .xlsx or .xls file.");
  if (!(Number(Size) > 0)) return refused("The file is empty.");
  if (extension === "xls" && Number(Size) > MAX_XLS_BYTES)
    return refused(XLS_TOO_BIG);
  if (Number(Size) > MAX_FILE_BYTES) return refused(TOO_BIG);

  // The browser's fingerprint of the file only spares a pointless upload; the
  // stored file's own is checked again when it is saved.
  if (typeof FileHash === "string" && /^[0-9a-f]{64}$/.test(FileHash)) {
    const copy = await queryFirst(
      `SELECT TOP 1 DumpId FROM dbo.TrnDump
       WHERE TypeKey = @TypeKey AND FileHash = @FileHash AND IsActive = 1`,
      { TypeKey, FileHash },
    );
    if (copy)
      return refused(
        `This exact file was already uploaded (upload #${copy.DumpId}). Nothing was uploaded.`,
      );
  }

  const storage = getStorage(); // before reserving, so a setup problem saves nothing
  // Our own name: the user's file name never becomes part of a storage key.
  const path = `dumps/${TypeKey}/${randomUUID()}.${extension}`;
  const contentType = CONTENT_TYPES[extension];
  const uploadUrl = await storage.dumpUploadUrl(path, contentType);
  const row = await queryFirst(
    `INSERT INTO dbo.TrnDump (TypeKey, FileName, FilePath, Status, UploadedBy)
     OUTPUT INSERTED.DumpId
     VALUES (@TypeKey, @FileName, @FilePath, 'uploading', @UserId)`,
    { TypeKey, FileName: name, FilePath: path, UserId: userId },
  );
  return succeeded({ dumpId: row.DumpId, uploadUrl, contentType });
}

/**
 * Takes the upload for processing, if nobody else has it. Returns the attempt
 * number, which the worker must still hold when it finishes, or null.
 */
async function claim(id) {
  const row = await queryFirst(
    `UPDATE dbo.TrnDump
     SET Status = 'processing', Attempt = Attempt + 1,
       ProcessingStartedAt = GETDATE(), ErrorMessage = NULL
     OUTPUT INSERTED.Attempt
     WHERE DumpId = @DumpId AND IsActive = 1
       AND (Status IN ('uploading', 'failed') OR (Status = 'processing'
         AND ProcessingStartedAt < DATEADD(second, -${STALE_SECONDS}, GETDATE())))`,
    { DumpId: id },
  );
  return row?.Attempt ?? null;
}

/**
 * For both "the file has arrived" and Retry. Returns { reply, job }; the caller
 * runs `job` after replying. Asking twice starts the work once.
 */
export async function startProcessing(value) {
  const dump = await findDump(dumpId(value));
  if (!dump) return { reply: refused(NOT_FOUND) };
  const state = (status) =>
    succeeded({ dumpId: dump.DumpId, status }, MSG_SAVED);
  if (dump.Status === "completed") return { reply: state("completed") };
  if (dump.Status === "uploading") {
    const size = await getStorage().dumpSize(dump.FilePath);
    if (!size)
      return {
        reply: refused("The file did not finish uploading. Please try again."),
      };
  }
  const attempt = await claim(dump.DumpId);
  return {
    reply: state("processing"),
    job: attempt === null ? undefined : () => processDump(dump, attempt),
  };
}

const clearRows = (type, id) =>
  execute(`DELETE FROM dbo.${type.table} WHERE DumpId = @DumpId`, {
    DumpId: id,
  });

/** One trip for all of them: row by row would take minutes. */
function insertRows(type, id, rows) {
  const columns = [
    { name: "DumpId", kind: "int", nullable: false },
    { name: "ExcelRow", kind: "int", nullable: false },
    ...type.columns.map(({ name, kind, required }) => ({
      name,
      kind,
      nullable: !required,
    })),
  ];
  return bulkInsert(
    type.table,
    columns,
    rows.map((row) => [
      id,
      row.ExcelRow,
      ...type.columns.map((c) => row[c.name]),
    ]),
  );
}

/** SQL that is true when rows `a` and `b` share their type's key; blanks match blanks. */
const sameKey = (type, a, b) =>
  `EXISTS (SELECT ${type.key.map((k) => `${a}.${k}`).join(", ")}
    INTERSECT SELECT ${type.key.map((k) => `${b}.${k}`).join(", ")})`;

/**
 * Looks rows up by their key. Named because SQL Server otherwise may read every
 * row of every upload for each row checked: minutes for 50,000 rows, not seconds.
 */
const byKey = (type) => `WITH (INDEX(IX_${type.table}_Key))`;

/** Uploads whose rows count: not deleted and fully saved. */
const LIVE_DUMPS = `SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed'`;

/**
 * Marks the upload completed, if every row is there and it was not deleted or
 * taken over meanwhile, and in the same step marks older rows with the same
 * key as replaced by it.
 */
async function publish(type, dump, attempt, { hash, size, rows, summary }) {
  const result = await queryFirst(
    `SET XACT_ABORT ON;
     BEGIN TRAN;
     UPDATE dbo.TrnDump
     SET Status = 'completed', FileHash = @FileHash, FileSize = @FileSize,
       RowTotal = @RowTotal, PeriodFrom = @PeriodFrom, PeriodTo = @PeriodTo,
       AccountLast4 = @AccountLast4, OpeningBalance = @OpeningBalance,
       ClosingBalance = @ClosingBalance, CompletedAt = GETDATE()
     WHERE DumpId = @DumpId AND Attempt = @Attempt AND IsActive = 1
       AND (SELECT COUNT(*) FROM dbo.${type.table} WHERE DumpId = @DumpId) = @RowTotal;
     UPDATE dbo.${type.table} SET IsActive = 0, ReplacedBy = @DumpId
     WHERE RowId IN (SELECT o.RowId FROM dbo.${type.table} n
         JOIN dbo.${type.table} o ${byKey(type)} ON ${sameKey(type, "n", "o")}
         WHERE n.DumpId = @DumpId AND o.IsActive = 1 AND o.DumpId <> @DumpId
           AND o.DumpId IN (${LIVE_DUMPS}))
       AND EXISTS (SELECT 1 FROM dbo.TrnDump WHERE DumpId = @DumpId
         AND Attempt = @Attempt AND Status = 'completed');
     COMMIT;
     SELECT COUNT(*) AS Changed FROM dbo.TrnDump
     WHERE DumpId = @DumpId AND Attempt = @Attempt AND Status = 'completed'`,
    {
      DumpId: dump.DumpId,
      Attempt: attempt,
      FileHash: hash,
      FileSize: size,
      RowTotal: rows,
      PeriodFrom: summary.periodFrom ?? null,
      PeriodTo: summary.periodTo ?? null,
      AccountLast4: summary.accountLast4 ?? null,
      OpeningBalance: summary.openingBalance ?? null,
      ClosingBalance: summary.closingBalance ?? null,
    },
  );
  return !!result?.Changed;
}

async function earlierCopy(dump, hash) {
  const row = await queryFirst(
    `SELECT DumpId FROM dbo.TrnDump
     WHERE TypeKey = @TypeKey AND FileHash = @FileHash AND IsActive = 1
       AND DumpId <> @DumpId`,
    { TypeKey: dump.TypeKey, FileHash: hash, DumpId: dump.DumpId },
  );
  return row?.DumpId ?? null;
}

const alreadyUploaded = (id) =>
  new DumpFileError(
    `This exact file was already uploaded${id ? ` (upload #${id})` : ""}.`,
  );

/** The bank, IRN and payment files, which a saved reconciliation status rests on. */
const feedsReconciliation = (type) =>
  ["bank", "grn", "payout"].some((key) => type === readyType(key));

/** Whether this upload replaced rows of earlier ones that the reconciliation uses. */
async function replacedRows(type, id) {
  if (!feedsReconciliation(type)) return false;
  const row = await queryFirst(
    `SELECT COUNT(*) AS Replaced FROM dbo.${type.table} WHERE ReplacedBy = @DumpId`,
    { DumpId: id },
  );
  return row?.Replaced > 0;
}

/** Reads the stored file and saves all of its rows, or none of them. */
async function processDump(dump, attempt) {
  const type = readyType(dump.TypeKey);
  let hash = null;
  try {
    const storage = getStorage();
    const size = await storage.dumpSize(dump.FilePath);
    if (!size)
      throw new DumpFileError("The stored file is missing. Upload it again.");
    // The upload link cannot limit the size, so check before reading it.
    if (size > MAX_FILE_BYTES) throw new DumpFileError(TOO_BIG);
    const bytes = await storage.dumpRead(dump.FilePath);
    // It could have been replaced since its size was checked.
    if (bytes.length > MAX_FILE_BYTES) throw new DumpFileError(TOO_BIG);
    hash = createHash("sha256").update(bytes).digest("hex");
    const copy = await earlierCopy(dump, hash);
    if (copy) throw alreadyUploaded(copy);

    const { rows, summary } = readDump(dump.TypeKey, bytes);
    await clearRows(type, dump.DumpId); // left over from an earlier attempt
    await insertRows(type, dump.DumpId, rows);
    const saved = await publish(type, dump, attempt, {
      hash,
      size,
      rows: rows.length,
      summary,
    });
    if (!saved) {
      if (await findDump(dump.DumpId)) await fail(dump, attempt, SAVE_BROKE);
      else await clearRows(type, dump.DumpId); // deleted while saving
    } else {
      // A corrected file: invoices worked out from the old rows are stale.
      if (await replacedRows(type, dump.DumpId)) await forgetSavedStatuses();
      if (type === readyType("purchase")) await recheckPasses();
    }
  } catch (err) {
    await fail(dump, attempt, await explain(dump, hash, err));
  }
}

/** What the uploader is told. Unexpected errors go to the log, not the screen. */
async function explain(dump, hash, err) {
  if (isDuplicate(err) && hash)
    return alreadyUploaded(await earlierCopy(dump, hash)).message;
  if (err instanceof DumpFileError)
    return [err.message, ...err.details].join("\n").slice(0, MAX_ERROR);
  console.error(`Upload ${dump.DumpId} failed`, err);
  return SAVE_BROKE;
}

async function fail(dump, attempt, message) {
  const type = readyType(dump.TypeKey);
  const params = { DumpId: dump.DumpId, Attempt: attempt };
  try {
    // Rows go first: while it still says processing, nobody else can start, so
    // these cannot be the rows of a later attempt.
    await execute(
      `DELETE FROM dbo.${type.table} WHERE DumpId = @DumpId AND EXISTS (
         SELECT 1 FROM dbo.TrnDump WHERE DumpId = @DumpId
           AND Attempt = @Attempt AND Status = 'processing')`,
      params,
    );
    await execute(
      `UPDATE dbo.TrnDump SET Status = 'failed', ErrorMessage = @ErrorMessage
       WHERE DumpId = @DumpId AND Attempt = @Attempt AND Status = 'processing'`,
      { ...params, ErrorMessage: message },
    );
  } catch (err) {
    // The page shows it as stopped after a while, and Retry clears the rows.
    console.error(`Could not record the failure of upload ${dump.DumpId}`, err);
  }
}

/**
 * For a file that never reached storage: the uploader removes their own entry.
 * Anything that got further can only be deleted by an Admin.
 */
export async function cancelUpload(userId, value) {
  const id = dumpId(value);
  const changed =
    id === null ? null : (
      await queryFirst(
        `UPDATE dbo.TrnDump SET IsActive = 0, DeletedBy = @UserId, DeletedAt = GETDATE()
         WHERE DumpId = @DumpId AND IsActive = 1 AND Status = 'uploading'
           AND UploadedBy = @UserId;
         SELECT @@ROWCOUNT AS Changed`,
        { DumpId: id, UserId: userId },
      )
    );
  return changed?.Changed ? succeeded(null, MSG_DELETED) : refused(NOT_FOUND);
}

/** Hides an upload and says who did it. Its record and file are kept. */
export async function deleteDump(userId, value) {
  const dump = await findDump(dumpId(value));
  if (!dump) return refused(NOT_FOUND);
  const type = readyType(dump.TypeKey);
  // Rows it replaced pass to the newest other upload holding the same key; if
  // none does, they come back. Rows of deleted uploads are left as they are.
  const holder = `FROM dbo.${type.table} live ${byKey(type)}
         WHERE live.IsActive = 1 AND live.DumpId <> @DumpId
           AND live.DumpId IN (${LIVE_DUMPS})
           AND ${sameKey(type, "live", type.table)}`;
  const mine = `ReplacedBy = @DumpId AND DumpId IN (${LIVE_DUMPS})
       AND EXISTS (SELECT 1 FROM dbo.TrnDump WHERE DumpId = @DumpId AND IsActive = 1)`;
  const changed = await queryFirst(
    `SET XACT_ABORT ON;
     BEGIN TRAN;
     UPDATE dbo.${type.table} SET ReplacedBy = (SELECT MAX(live.DumpId) ${holder})
     WHERE ${mine} AND EXISTS (SELECT 1 ${holder});
     UPDATE dbo.${type.table} SET IsActive = 1, ReplacedBy = NULL
     WHERE ${mine};
     UPDATE dbo.TrnDump SET IsActive = 0, DeletedBy = @UserId, DeletedAt = GETDATE()
     WHERE DumpId = @DumpId AND IsActive = 1;
     SELECT @@ROWCOUNT AS Changed;
     COMMIT`,
    { DumpId: dump.DumpId, UserId: userId },
  );
  if (!changed?.Changed) return refused(NOT_FOUND);
  // Saved rows stay with their hidden upload; half-saved ones are not kept.
  if (dump.Status !== "completed") await clearRows(type, dump.DumpId);
  else if (feedsReconciliation(type)) await forgetSavedStatuses();
  else if (type === readyType("purchase")) await recheckPasses();
  return succeeded(null, MSG_DELETED);
}
