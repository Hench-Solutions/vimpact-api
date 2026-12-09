// Saved invoice uploads as Label Printing reads them. Prices are left out.
import { query } from "../../db/index.js";
import { refused, succeeded } from "../../utils/response.js";
import { dumpId } from "./uploads.js";

const USABLE =
  "d.TypeKey = 'invoice' AND d.IsActive = 1 AND d.Status = 'completed'";

/** The newest invoice uploads that can be printed from. */
export async function listLabelUploads() {
  // shortcut: only the newest 20 are offered, add search when someone needs an older one.
  const result = await query(
    `SELECT TOP 20 d.DumpId, d.FileName,
       CONVERT(varchar(10), d.PeriodFrom, 23) AS PeriodFrom,
       CONVERT(varchar(10), d.PeriodTo, 23) AS PeriodTo
     FROM dbo.TrnDump d WHERE ${USABLE}
     ORDER BY d.DumpId DESC`,
  );
  return succeeded(result.recordset || []);
}

/**
 * One upload's item lines in sheet order. Lines a later upload replaced are
 * only counted, so old box counts are not printed.
 */
export async function labelLines(value) {
  const id = dumpId(value);
  const result =
    id === null ? null : (
      await query(
        `SELECT r.ExcelRow, r.IsActive,
           CONVERT(varchar(10), r.InvoiceDate, 23) AS InvoiceDate,
           r.BillNo, r.Particulars, r.PoNumber, r.DocketNo, r.Transporter,
           r.SkuCode, r.ItemDetails, r.Boxes, r.Quantity, r.Unit
         FROM dbo.TrnDumpInvoiceRow r
         JOIN dbo.TrnDump d ON d.DumpId = r.DumpId
         WHERE r.DumpId = @DumpId AND ${USABLE}
         ORDER BY r.RowId`,
        { DumpId: id },
      )
    );
  const rows = result?.recordset || [];
  if (!rows.length) return refused("Invoice upload not found.");
  const lines = rows.filter((r) => r.IsActive);
  return succeeded({
    lines: lines.map(({ IsActive: _, ...line }) => line),
    replaced: rows.length - lines.length,
  });
}
