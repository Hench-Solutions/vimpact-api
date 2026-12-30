// Purchase invoices whose voucher is on the portal, with no matching gate pass.
import { query } from "../db/index.js";
import { succeeded } from "../utils/response.js";
import { billKey } from "./gatePass/verify.js";
import { listPurchases } from "./purchases.js";

/** Active gate passes that already name an invoice, by the same key as a bill. */
async function uploadedInvoiceKeys() {
  const { recordset } = await query(
    `SELECT InvoiceNo FROM dbo.TrnGatePass
     WHERE IsActive = 1 AND InvoiceNo IS NOT NULL`,
  );
  return new Set(
    (recordset || []).map((row) => billKey(row.InvoiceNo)).filter(Boolean),
  );
}

/**
 * Vouchers in the live uploads whose bill has no active gate pass.
 * filters: { search, from, to }; dates are the voucher's own.
 */
export async function listMissedGatePasses(filters = {}) {
  const [listed, uploaded] = await Promise.all([
    listPurchases(filters),
    uploadedInvoiceKeys(),
  ]);
  if (listed.errorObj?.[0]?.errorCode) return listed;
  return succeeded({
    items: listed.responseObj.items.filter(
      (voucher) => !uploaded.has(billKey(voucher.billNo)),
    ),
  });
}
