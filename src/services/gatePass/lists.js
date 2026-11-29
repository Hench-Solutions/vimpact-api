// Reading passes and their photos.
import { executeScalar, query, queryFirst } from "../../db/index.js";
import { FORBIDDEN, MSG_FORBIDDEN } from "../../utils/constants.js";
import { listed, refused, succeeded } from "../../utils/response.js";
import { tryGetStorage } from "../storage/index.js";

function mapListItem(row) {
  return {
    gatePassId: row.GatePassId,
    gatePassNo: row.GatePassNo,
    status: row.Status,
    createdAt: row.CreatedAt,
    photoCount: row.PhotoCount,
    firstPhotoUrl: row.FirstPhotoUrl,
    editUsed: !!row.EditUsed,
    guardName: row.GuardName ?? undefined,
    invoiceNo: row.InvoiceNo,
    invoiceDate: row.InvoiceDate,
    vendorName: row.VendorName,
    amount: row.Amount != null ? Number(row.Amount) : null,
    ocrStatus: row.OcrStatus || "pending",
  };
}

const LIST_COLUMNS = `
        gp.GatePassId, gp.GatePassNo, gp.Status, gp.CreatedAt, gp.EditUsed,
        u.Name AS GuardName,
        gp.InvoiceNo, gp.InvoiceDate, gp.VendorName, gp.Amount, gp.OcrStatus,
        (SELECT COUNT(*) FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1) AS PhotoCount,
        (SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1 ORDER BY PhotoId) AS FirstPhotoUrl`;

const LIST_FROM = `
     FROM dbo.TrnGatePass gp
     JOIN dbo.MstUser u ON u.UserId = gp.GuardId`;

/** Rows to API items, with short-lived photo links when storage is set up. */
async function toListItems(rows = []) {
  const storage = tryGetStorage();
  return Promise.all(
    rows.map(async (row) => {
      const item = mapListItem(row);
      // Without S3, keep DB relative paths (/gatepass/...) — same as .NET.
      if (item.firstPhotoUrl && storage?.getDownloadPresignedUrl) {
        item.firstPhotoUrl = await storage.getDownloadPresignedUrl(
          item.firstPhotoUrl,
        );
      }
      return item;
    }),
  );
}

/** Every saved pass, newest first: one guard's history, or everyone's. */
async function listPasses(guardId = null) {
  const result = await query(
    `SELECT ${LIST_COLUMNS} ${LIST_FROM}
     WHERE gp.IsActive = 1 AND (@GuardId IS NULL OR gp.GuardId = @GuardId)
     ORDER BY gp.CreatedAt DESC`,
    { GuardId: guardId },
  );
  return listed(await toListItems(result.recordset));
}

export const listByGuard = (guardId) => listPasses(guardId);
export const listAll = () => listPasses();

const MAX_PAGE_SIZE = 100;
const MAX_PAGE = 1_000_000; // keeps the row offset a number SQL accepts
const DEFAULT_PAGE_SIZE = 20;

const positiveInt = (value, fallback) => {
  const n = Math.floor(Number(value));
  return n >= 1 ? n : fallback;
};

/** "YYYY-MM-DD" if it is a real day, else null. */
function realDay(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""))) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ?
      value
    : null;
}

/** Minutes the viewer is ahead of the database clock (UTC). 0 if unusable. */
export function viewerOffset(value) {
  const minutes = Number(value);
  return Number.isInteger(minutes) && minutes >= -720 && minutes <= 840 ?
      minutes
    : 0;
}

const MINUTE_MS = 60_000;

/** The stored time at which the viewer's `day` (plus `add` days) begins. */
function startOfDay(day, offset, add = 0) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + add);
  return new Date(date.getTime() - offset * MINUTE_MS);
}

/**
 * One page of saved passes, newest first.
 * filters: { page, pageSize, from, to, search, pending, tz }
 */
export async function listPassPage(filters = {}) {
  const page = Math.min(MAX_PAGE, positiveInt(filters.page, 1));
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    positiveInt(filters.pageSize, DEFAULT_PAGE_SIZE),
  );
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const offset = viewerOffset(filters.tz);
  const search = String(filters.search ?? "")
    .trim()
    .slice(0, 100);

  // Only fixed text is added to the SQL; every value is a parameter.
  const where = ["gp.IsActive = 1"];
  const params = {};
  if (from) {
    where.push("gp.CreatedAt >= @From");
    params.From = startOfDay(from, offset);
  }
  if (to) {
    where.push("gp.CreatedAt < @Before");
    params.Before = startOfDay(to, offset, 1);
  }
  if (search) {
    where.push(
      "(gp.GatePassNo LIKE @Search ESCAPE '!' OR u.Name LIKE @Search ESCAPE '!')",
    );
    // % _ [ are wildcards to LIKE; match them as ordinary characters.
    params.Search = `%${search.replace(/[!%_[]/g, "!$&")}%`;
  }
  if (filters.pending) where.push("gp.InvoiceNo IS NULL");
  const condition = `WHERE ${where.join(" AND ")}`;

  const [count, result] = await Promise.all([
    queryFirst(`SELECT COUNT(*) AS Cnt ${LIST_FROM} ${condition}`, params),
    query(
      `SELECT ${LIST_COLUMNS} ${LIST_FROM} ${condition}
       ORDER BY gp.CreatedAt DESC, gp.GatePassId DESC
       OFFSET @Skip ROWS FETCH NEXT @Take ROWS ONLY`,
      { ...params, Skip: (page - 1) * pageSize, Take: pageSize },
    ),
  ]);
  return {
    items: await toListItems(result.recordset),
    total: Number(count?.Cnt || 0),
    page,
    pageSize,
  };
}

/** The paged form of the office list. An empty page still carries the total. */
export async function listPage(filters) {
  const responseObj = await listPassPage(filters);
  return succeeded(responseObj);
}

export async function getGatePass(gatePassId) {
  const id = Number(gatePassId);
  const row =
    Number.isInteger(id) && id > 0 ?
      await queryFirst(
        `SELECT ${LIST_COLUMNS} ${LIST_FROM}
         WHERE gp.IsActive = 1 AND gp.GatePassId = @GatePassId`,
        { GatePassId: id },
      )
    : null;
  if (!row) return refused("Gate pass not found.");
  return succeeded((await toListItems([row]))[0]);
}

export async function getPhotos(gatePassId, ownerId = null) {
  if (ownerId != null) {
    const owner = await getOwnerGuardId(gatePassId);
    if (Number(owner) !== Number(ownerId)) {
      return refused(MSG_FORBIDDEN, FORBIDDEN);
    }
  }

  const result = await query(
    `SELECT PhotoId, FilePath AS Url FROM dbo.TrnGatePassPhoto
     WHERE GatePassId = @GatePassId AND IsActive = 1
     ORDER BY PhotoId`,
    { GatePassId: gatePassId },
  );
  const storage = tryGetStorage();
  const photos = await Promise.all(
    (result.recordset || []).map(async (r) => {
      const signedUrl =
        storage?.getDownloadPresignedUrl ?
          await storage.getDownloadPresignedUrl(r.Url)
        : r.Url;
      return {
        photoId: r.PhotoId,
        url: signedUrl || r.Url,
      };
    }),
  );
  return listed(photos);
}

async function getOwnerGuardId(gatePassId) {
  return executeScalar(
    `SELECT GuardId FROM dbo.TrnGatePass WHERE GatePassId = @GatePassId`,
    { GatePassId: gatePassId },
  );
}
