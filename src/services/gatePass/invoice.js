// Invoice details, typed or read by OCR.
import { execute, executeScalar, queryFirst } from "../../db/index.js";
import { MSG_SAVED } from "../../utils/constants.js";
import { refused, succeeded } from "../../utils/response.js";
import { parseInvoiceFields } from "../invoiceParser.js";
import { extractText } from "../ocrService.js";
import { getStorage } from "../storage/index.js";
import { passInvoiceStatus, verifyPass } from "./verify.js";

async function saveInvoiceRow(
  gatePassId,
  invoiceNo,
  invoiceDate,
  vendorName,
  amount,
  ocrStatus,
  rawText,
) {
  return execute(
    `UPDATE dbo.TrnGatePass
     SET InvoiceNo = @InvoiceNo, InvoiceDate = @InvoiceDate, VendorName = @VendorName,
         Amount = @Amount, OcrStatus = @OcrStatus, OcrRawText = COALESCE(@RawText, OcrRawText)
     WHERE GatePassId = @GatePassId AND IsActive = 1`,
    {
      GatePassId: gatePassId,
      InvoiceNo: invoiceNo,
      InvoiceDate: invoiceDate,
      VendorName: vendorName,
      Amount: amount,
      OcrStatus: ocrStatus,
      RawText: rawText,
    },
  );
}

/**
 * OCR only fills blank fields: saved details are never replaced or cleared, and
 * a hand-saved pass stays "manual". Returns the row as stored afterwards.
 */
async function saveOcrResult(gatePassId, fields, rawText) {
  const { invoiceNo, invoiceDate, amount } = fields;
  if (invoiceNo == null && invoiceDate == null && amount == null) {
    await execute(
      `UPDATE dbo.TrnGatePass
       SET OcrStatus = 'failed', OcrRawText = COALESCE(@RawText, OcrRawText)
       WHERE GatePassId = @GatePassId AND InvoiceNo IS NULL
         AND InvoiceDate IS NULL AND VendorName IS NULL AND Amount IS NULL`,
      { GatePassId: gatePassId, RawText: rawText },
    );
  } else {
    await execute(
      `UPDATE dbo.TrnGatePass
       SET InvoiceNo = COALESCE(InvoiceNo, @InvoiceNo),
           InvoiceDate = COALESCE(InvoiceDate, @InvoiceDate),
           Amount = COALESCE(Amount, @Amount),
           OcrStatus = CASE WHEN OcrStatus = 'manual' THEN OcrStatus ELSE 'ok' END,
           OcrRawText = COALESCE(@RawText, OcrRawText)
       WHERE GatePassId = @GatePassId`,
      {
        GatePassId: gatePassId,
        InvoiceNo: invoiceNo,
        InvoiceDate: invoiceDate,
        Amount: amount,
        RawText: rawText,
      },
    );
  }
  return queryFirst(
    `SELECT InvoiceNo, InvoiceDate, VendorName, Amount, OcrStatus
     FROM dbo.TrnGatePass WHERE GatePassId = @GatePassId`,
    { GatePassId: gatePassId },
  );
}

export async function runOcr(gatePassId) {
  const relativePath = await executeScalar(
    `SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto
     WHERE GatePassId = @GatePassId AND IsActive = 1
     ORDER BY PhotoId`,
    { GatePassId: gatePassId },
  );

  if (!relativePath) {
    return refused("This gate pass has no uploaded documents to read.");
  }

  const storage = getStorage();
  let imageBytes;
  try {
    imageBytes = await storage.readByRelativePath(relativePath);
  } catch {
    return refused("The document file could not be found on the server.");
  }

  const { rawText, error } = await extractText(imageBytes);
  if (error) {
    await saveOcrResult(gatePassId, {}, error);
    return refused(error);
  }

  const fields = parseInvoiceFields(rawText || "");
  const found = Object.values(fields).some((value) => value != null);
  const row = await saveOcrResult(gatePassId, fields, rawText);

  // Match .NET: non-null InvoiceObj is Success even when ocrStatus=failed.
  return succeeded({
    gatePassId,
    invoiceNo: row?.InvoiceNo ?? null,
    invoiceDate: row?.InvoiceDate ?? null,
    vendorName: row?.VendorName ?? null,
    amount: row?.Amount != null ? Number(row.Amount) : null,
    ocrStatus: found ? (row?.OcrStatus ?? "ok") : "failed",
  });
}

// DECIMAL(18,2) and DATE; the amount limit also keeps cents exact in JavaScript.
const MAX_AMOUNT = 1e13;
const isRealDate = (date) =>
  date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 9999;

// Column sizes on the database.
const INVOICE_LIMITS = [
  ["Invoice number", 50],
  ["Vendor name", 150],
];

export async function saveInvoice(
  gatePassId,
  invoiceNo,
  invoiceDate,
  vendorName,
  amount,
) {
  const texts = [invoiceNo, vendorName];
  for (const [i, [label, max]] of INVOICE_LIMITS.entries()) {
    if (String(texts[i] ?? "").length > max)
      return refused(`${label} can be at most ${max} characters.`);
  }
  // An unreadable date or number fails both comparisons.
  if (invoiceDate != null && !isRealDate(invoiceDate))
    return refused("Enter a valid invoice date.");
  if (amount != null && !(Math.abs(amount) < MAX_AMOUNT))
    return refused("Enter a valid amount.");
  const rows = await saveInvoiceRow(
    gatePassId,
    invoiceNo ?? null,
    invoiceDate ?? null,
    vendorName ?? null,
    amount ?? null,
    "manual",
    null,
  );
  if (rows === 0) return refused("Gate pass not found.");
  const verified = await verifyPass(gatePassId, {
    InvoiceNo: invoiceNo,
    Amount: amount,
  });
  return succeeded(
    {
      invoiceStatus: passInvoiceStatus({
        InvoiceNo: invoiceNo ?? null,
        InvoiceVerified: verified,
      }),
    },
    MSG_SAVED,
  );
}
