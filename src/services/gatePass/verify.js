// A gate pass is verified when its invoice number and vendor are in the Purchase
// Voucher dump: the same bill number from the same supplier.
import { execute, query } from "../../db/index.js";
import { searchText } from "../../utils/listFilters.js";
import { refused, succeeded } from "../../utils/response.js";

const CURRENT =
  "IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')";
const CHUNK = 500;
const SEARCH_LIMIT = 20;

/** "0705 / 26-27" and "0705/26-27" are the same bill. */
const billKey = (value) =>
  String(value ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");

/** "AGLO PACKAGINGS LTD (HOWRAH)" and "Aglo Packagings" are the same supplier. */
const nameKey = (value) =>
  String(value ?? "")
    .toUpperCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\b(LTD|LIMITED|PVT|PRIVATE|LLP|CO|COMPANY)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** One name inside the other, as whole words; a letter or two proves nothing. */
const sameName = (a, b) =>
  a.length >= 3 &&
  b.length >= 3 &&
  (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));

/** Supplier names by bill number, over every live purchase upload. */
async function loadVouchers() {
  // shortcut: every voucher is read; index by bill number when a year of files makes it slow.
  const { recordset } = await query(
    `SELECT DISTINCT BillNo, Particulars FROM dbo.TrnDumpPurchaseRow WHERE ${CURRENT}`,
  );
  const vouchers = new Map();
  for (const { BillNo, Particulars } of recordset) {
    const key = billKey(BillNo);
    vouchers.set(key, [...(vouchers.get(key) ?? []), nameKey(Particulars)]);
  }
  return vouchers;
}

export function isVerified(vouchers, invoiceNo, vendorName) {
  const key = billKey(invoiceNo);
  if (!key) return false;
  const vendor = nameKey(vendorName);
  return (vouchers.get(key) ?? []).some((name) => sameName(name, vendor));
}

/** Checks one pass against the dump and saves the result; never throws. */
export async function verifyPass(gatePassId, invoiceNo, vendorName) {
  try {
    const verified = isVerified(await loadVouchers(), invoiceNo, vendorName);
    await execute(
      "UPDATE dbo.TrnGatePass SET InvoiceVerified = @Verified WHERE GatePassId = @GatePassId",
      { GatePassId: gatePassId, Verified: verified ? 1 : 0 },
    );
    return verified;
  } catch (err) {
    console.error("Gate pass not checked against purchases:", err.message);
    return false;
  }
}

/** After a purchase upload is added or deleted: checks every pass with an invoice again. */
export async function recheckPasses() {
  try {
    const vouchers = await loadVouchers();
    const { recordset } = await query(
      `SELECT GatePassId, InvoiceNo, VendorName, InvoiceVerified
       FROM dbo.TrnGatePass WHERE IsActive = 1 AND InvoiceNo IS NOT NULL`,
    );
    const changed = recordset.filter(
      (p) =>
        isVerified(vouchers, p.InvoiceNo, p.VendorName) !== !!p.InvoiceVerified,
    );
    for (const verified of [true, false]) {
      const ids = changed
        .filter((p) => !p.InvoiceVerified === verified)
        .map((p) => p.GatePassId);
      for (let at = 0; at < ids.length; at += CHUNK) {
        const chunk = ids.slice(at, at + CHUNK);
        await execute(
          `UPDATE dbo.TrnGatePass SET InvoiceVerified = ${verified ? 1 : 0}
           WHERE GatePassId IN (${chunk.map((_, i) => `@i${i}`).join(", ")})`,
          Object.fromEntries(chunk.map((id, i) => [`i${i}`, id])),
        );
      }
    }
  } catch (err) {
    console.error("Gate passes not checked again:", err.message);
  }
}

/** How well a voucher's bill number fits what was typed; 0 is not at all. */
function billScore(billNo, key) {
  const bill = billKey(billNo);
  if (!key || !bill) return 0;
  if (bill === key) return 4;
  // A short number is part of too many others to mean anything.
  const part = Math.min(bill.length, key.length) >= 3;
  return part && (bill.includes(key) || key.includes(bill)) ? 2 : 0;
}

/**
 * Purchase vouchers that could be a pass's invoice, best first, one per bill and
 * supplier. Either the number or at least half the party name's words must fit.
 */
export async function searchPurchases(invoiceNo, vendorName) {
  const key = billKey(searchText(invoiceNo));
  const words = nameKey(searchText(vendorName))
    .split(" ")
    .filter((word) => word.length >= 3);
  if (!key && !words.length)
    return refused("Enter an invoice number or party name to search.");

  // shortcut: every voucher is read; filter in SQL when a year of files makes it slow.
  const { recordset } = await query(
    `SELECT BillNo, Particulars, CONVERT(varchar(10), MIN(VoucherDate), 23) AS VoucherDate,
       SUM(Amount) AS Amount, SUM(GstAmount) AS GstAmount, COUNT(*) AS ItemCount
     FROM dbo.TrnDumpPurchaseRow WHERE ${CURRENT}
     GROUP BY BillNo, Particulars`,
  );
  const items = (recordset || [])
    .map((row) => {
      const name = nameKey(row.Particulars);
      const share =
        words.filter((word) => name.includes(word)).length /
        (words.length || 1);
      const bill = billScore(row.BillNo, key);
      return { row, score: bill || share >= 0.5 ? bill + share * 1.5 : 0 };
    })
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, SEARCH_LIMIT)
    .map(({ row }) => ({
      billNo: row.BillNo,
      supplier: row.Particulars,
      date: row.VoucherDate,
      total:
        Math.round(
          (Number(row.Amount || 0) + Number(row.GstAmount || 0)) * 100,
        ) / 100,
      itemCount: Number(row.ItemCount),
    }));
  return succeeded({ items });
}

export const passInvoiceStatus = ({ InvoiceNo, InvoiceVerified }) =>
  InvoiceNo == null ? "awaiting"
  : InvoiceVerified ? "verified"
  : "review";
