// Reading passes and their photos.
import { executeScalar, query, queryFirst } from "../../db/index.js";
import { FORBIDDEN, MSG_FORBIDDEN } from "../../utils/constants.js";
import {
  likePattern,
  paging,
  realDay,
  searchText,
  sortOrder,
  startOfDay,
  viewerOffset,
} from "../../utils/listFilters.js";
import { listed, refused, succeeded } from "../../utils/response.js";
import { tryGetStorage } from "../storage/index.js";
import { passInvoiceStatus } from "./verify.js";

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
    invoiceStatus: passInvoiceStatus(row),
  };
}

const LIST_COLUMNS = `
        gp.GatePassId, gp.GatePassNo, gp.Status, gp.CreatedAt, gp.EditUsed,
        u.Name AS GuardName,
        gp.InvoiceNo, gp.InvoiceDate, gp.VendorName, gp.Amount, gp.OcrStatus, gp.InvoiceVerified,
        (SELECT COUNT(*) FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1) AS PhotoCount,
        (SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1 ORDER BY PhotoId) AS FirstPhotoUrl`;

/** The invoice filter of the office list; "1" is the old "waiting for invoice". */
const INVOICE_FILTERS = {
  1: "gp.InvoiceNo IS NULL",
  review: "gp.InvoiceNo IS NOT NULL AND gp.InvoiceVerified = 0",
  verified: "gp.InvoiceVerified = 1",
  untagged: "gp.InvoiceVerified = 0",
};

const LIST_FROM = `
     FROM dbo.TrnGatePass gp
     JOIN dbo.MstUser u ON u.UserId = gp.GuardId`;

/** The office list's headings that sort. */
const SORTABLE = {
  no: "gp.GatePassNo",
  date: "gp.CreatedAt",
  guard: "u.Name",
  documents:
    "(SELECT COUNT(*) FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1)",
  invoice: "NULLIF(gp.InvoiceNo, '')",
};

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

/** One guard's saved passes, newest first. */
async function listPasses(guardId) {
  const result = await query(
    `SELECT ${LIST_COLUMNS} ${LIST_FROM}
     WHERE gp.IsActive = 1 AND gp.GuardId = @GuardId
     ORDER BY gp.CreatedAt DESC`,
    { GuardId: guardId },
  );
  return listed(await toListItems(result.recordset));
}

export const listByGuard = (guardId) => listPasses(guardId);

/**
 * One page of saved passes, newest first unless a heading is chosen.
 * filters: { page, pageSize, from, to, search, pending, tz, sort, dir }
 */
export async function listPassPage(filters = {}) {
  const { page, pageSize } = paging(filters);
  const from = realDay(filters.from);
  const to = realDay(filters.to);
  const offset = viewerOffset(filters.tz);
  const search = searchText(filters.search);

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
    params.Search = likePattern(search);
  }
  if (Object.hasOwn(INVOICE_FILTERS, filters.pending))
    where.push(INVOICE_FILTERS[filters.pending]);
  const condition = `WHERE ${where.join(" AND ")}`;

  const [count, result] = await Promise.all([
    queryFirst(`SELECT COUNT(*) AS Cnt ${LIST_FROM} ${condition}`, params),
    query(
      `SELECT ${LIST_COLUMNS} ${LIST_FROM} ${condition}
       ORDER BY ${sortOrder(filters, SORTABLE, "gp.GatePassId") ?? "gp.CreatedAt DESC, gp.GatePassId DESC"}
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
  // Read together; the photos are used only once the owner is checked.
  const [owner, result] = await Promise.all([
    ownerId != null ? getOwnerGuardId(gatePassId) : null,
    query(
      `SELECT PhotoId, FilePath AS Url FROM dbo.TrnGatePassPhoto
       WHERE GatePassId = @GatePassId AND IsActive = 1
       ORDER BY PhotoId`,
      { GatePassId: gatePassId },
    ),
  ]);
  if (ownerId != null && Number(owner) !== Number(ownerId)) {
    return refused(MSG_FORBIDDEN, FORBIDDEN);
  }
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
