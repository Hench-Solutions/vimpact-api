// Saved invoice uploads as Label Printing reads them. Prices are left out.
import { query, queryFirst } from "../../db/index.js";
import { realDay } from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";
import { dumpId } from "./uploads.js";

/**
 * Item lines of the current invoices dated between `from` and `to`, in sheet
 * order. A bill a later upload replaced is only there once, as its newest.
 */
export async function labelInvoices({ from, to } = {}) {
  const start = realDay(from);
  const end = realDay(to);
  if (!start && !end) return refused("Choose a date range.");
  const where = [
    "r.IsActive = 1",
    "d.TypeKey = 'invoice' AND d.IsActive = 1 AND d.Status = 'completed'",
  ];
  const params = {};
  if (start) {
    where.push("r.InvoiceDate >= @From");
    params.From = start;
  }
  if (end) {
    where.push("r.InvoiceDate <= @To");
    params.To = end;
  }
  const result = await query(
    `SELECT r.ExcelRow, CONVERT(varchar(10), r.InvoiceDate, 23) AS InvoiceDate,
       r.BillNo, r.Particulars, r.PoNumber, r.DocketNo, r.Transporter,
       r.SkuCode, r.ItemDetails, r.Boxes, r.Quantity, r.Unit
     FROM dbo.TrnDumpInvoiceRow r
     JOIN dbo.TrnDump d ON d.DumpId = r.DumpId
     WHERE ${where.join(" AND ")}
     ORDER BY r.InvoiceDate, r.DumpId, r.RowId`,
    params,
  );
  return succeeded({ lines: result.recordset || [] });
}

/** How a file saved from the label screen is getting on, for its uploader. */
export async function invoiceUploadStatus(value) {
  const id = dumpId(value);
  const row =
    id === null ? null : (
      await queryFirst(
        `SELECT Status, ErrorMessage FROM dbo.TrnDump
         WHERE DumpId = @DumpId AND TypeKey = 'invoice' AND IsActive = 1`,
        { DumpId: id },
      )
    );
  return row ?
      succeeded({ status: row.Status, error: row.ErrorMessage })
    : refused("Upload not found.");
}

/** Label users may only add invoice files, so the others stay with Data Uploads. */
export async function isInvoiceUpload(value) {
  const id = dumpId(value);
  const row =
    id === null ? null : (
      await queryFirst(
        "SELECT TypeKey FROM dbo.TrnDump WHERE DumpId = @DumpId AND IsActive = 1",
        { DumpId: id },
      )
    );
  return row?.TypeKey === "invoice";
}
