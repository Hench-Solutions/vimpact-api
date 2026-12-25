// The reconciliation reads these clean tables: what it uses from each document,
// under names that suit any party. The dump tables keep every column of the file.
// A party whose files look different needs its own dump table and a mapping here.

/** Rows of uploads that count; a later upload's rows replace older ones. */
export const CURRENT =
  "IsActive = 1 AND DumpId IN (SELECT DumpId FROM dbo.TrnDump WHERE IsActive = 1 AND Status = 'completed')";

/**
 * Upload type -> its clean table and how that is filled: [clean, from the dump].
 * Filled again as a whole, so replaced and restored rows need no care of their own.
 */
export const NORMALISED = {
  invoice: {
    table: "TrnNormInvoice",
    dump: "TrnDumpInvoiceRow",
    // One row per bill. Sales returns are their own document: their SR- lines stay out.
    where: "BillNo NOT LIKE 'SR-%'",
    group: "BillNo",
    columns: [
      ["DumpId", "MIN(DumpId)"],
      ["BillNo"],
      ["InvoiceDate", "MIN(InvoiceDate)"],
      ["Party", "MIN(Particulars)"],
      ["PoNumber", "MIN(PoNumber)"],
      ["DocketNo", "MIN(DocketNo)"],
      ["Transporter", "MIN(Transporter)"],
      ["Quantity", "SUM(Quantity)"],
      ["Amount", "SUM(Amount)"],
    ],
  },
  grn: {
    table: "TrnNormGoodsReceipt",
    dump: "TrnDumpGrnRow",
    columns: [
      ["RowId"],
      ["DumpId"],
      ["Party", "'Flipkart'"],
      ["ReceiptNo", "IrnId"],
      ["ReceiptStatus", "IrnStatus"],
      ["VendorBillNo", "VendorInvoiceId"],
      ["PartyInvoiceId", "InvoiceId"],
      ["ReceiptDate", "IrnCreatedAt"],
      ["InvoiceQuantity"],
      ["ReceivedQuantity"],
      ["RejectedQuantity"],
      ["RejectionReason"],
      ["InvoiceAmount"],
      ["Warehouse", "WarehouseName"],
    ],
  },
  payout: {
    table: "TrnNormPayment",
    dump: "TrnDumpPayoutRow",
    columns: [
      ["RowId"],
      ["DumpId"],
      ["Party", "'Flipkart'"],
      ["InvoiceRef", "InvoiceNumber"],
      ["InvoiceType"],
      ["InvoiceAmount"],
      ["PartyInvoiceId", "ErpId"],
      ["TdsAmount"],
      ["PaymentAmount"],
      ["PaymentDate"],
      ["UtrNumber"],
      ["Charges", "BankCharges"],
      ["PaymentRef", "CheckNumber"],
    ],
  },
  bank: {
    table: "TrnNormBankCredit",
    dump: "TrnDumpBankRow",
    where: "Deposit > 0",
    columns: [["RowId"], ["DumpId"], ["TxnDate"], ["RefNo"], ["Deposit"]],
  },
  return: {
    table: "TrnNormReturn",
    dump: "TrnDumpReturnRow",
    columns: [
      ["RowId"],
      ["DumpId"],
      ["ReturnNo", "BillNo"],
      ["SaleBillNo"],
      ["ReturnDate"],
      ["Quantity"],
      ["Amount"],
    ],
  },
};

/**
 * Saves and deletes take turns: each rewrites a clean table while reading every
 * upload's state, so two at once would deadlock.
 */
export const TAKE_TURNS =
  "EXEC sp_getapplock @Resource = 'vimpact:uploads', @LockMode = 'Exclusive', @LockOwner = 'Transaction';";

/**
 * SQL that fills a type's clean table again; "" for a type the reconciliation
 * does not use. Run it inside the transaction that changes what counts, one
 * such transaction at a time.
 */
export function refreshSql(typeKey) {
  const clean = NORMALISED[typeKey];
  if (!clean) return "";
  const { table, dump, where, group } = clean;
  // Source says which documents a row came from: each refills its own rows.
  const columns = [["Source", `'${typeKey}'`], ...clean.columns];
  return `DELETE FROM dbo.${table} WHERE Source = '${typeKey}';
     INSERT INTO dbo.${table} (${columns.map(([name]) => name).join(", ")})
     SELECT ${columns.map(([name, from]) => from ?? name).join(", ")}
     FROM dbo.${dump} WHERE ${CURRENT}${where ? ` AND ${where}` : ""}${
       group ? ` GROUP BY ${group}` : ""
     };`;
}
