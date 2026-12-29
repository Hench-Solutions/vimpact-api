// The kinds of file that can be uploaded. Each lists its columns in file order:
// [heading in the file, column in the database, kind]. A kind ending in "!" must
// have a value; one ending in "?" is a column only some versions of the report
// have. This one list drives the heading check, the reader, the insert
// and the row view, so the database table must have the matching columns.

/** Longest value for each text kind; the SQL columns are the same size. */
export const TEXT_LIMITS = { text: 200, long: 1000 };

/** Decimal places each number kind holds; the SQL columns are the same. */
export const DECIMAL_PLACES = { money: 2, decimal: 3 };

const BANK_COLUMNS = [
  ["Date", "TxnDate", "bankdate!"],
  ["Narration", "Narration", "long"],
  ["Chq./Ref.No.", "RefNo", "text"],
  ["Value Dt", "ValueDate", "bankdate!"],
  ["Withdrawal Amt.", "Withdrawal", "money"],
  ["Deposit Amt.", "Deposit", "money"],
  ["Closing Balance", "ClosingBalance", "money!"],
];

const GRN_COLUMNS = [
  ["Super Category", "SuperCategory", "text"],
  ["Category", "Category", "text"],
  ["Vertical", "Vertical", "text"],
  ["Receive Completed Remark", "ReceiveCompletedRemark", "long"],
  ["Invoice Quantity Difference", "InvoiceQuantityDifference", "qty"],
  ["Tenant ID", "TenantId", "text"],
  ["Tenant Name", "TenantName", "text"],
  ["Vendor Site Name", "VendorSiteName", "text"],
  ["Vendor Site OUID", "VendorSiteOuid", "text"],
  ["Warehouse Name", "WarehouseName", "text"],
  ["Warehouse OUID", "WarehouseOuid", "text"],
  ["Order ID", "OrderId", "text"],
  ["Consignment ID", "ConsignmentId", "text"],
  ["IRN ID", "IrnId", "text!"],
  ["IRN Status", "IrnStatus", "text"],
  ["Inventory Type", "InventoryType", "text"],
  ["Marketplace", "Marketplace", "text"],
  ["Movement Type", "MovementType", "text"],
  ["Doc ID", "DocId", "text"],
  ["IRN Created At Date", "IrnCreatedAt", "datetime"],
  ["Received Quantity", "ReceivedQuantity", "qty"],
  ["Rejected Quantity", "RejectedQuantity", "qty"],
  ["Rejection Reason", "RejectionReason", "long"],
  ["QC Still Unresolved Quantity", "QcUnresolvedQuantity", "qty"],
  ["Vendor Invoice ID", "VendorInvoiceId", "text"],
  ["Invoice ID", "InvoiceId", "text"],
  ["Vendor Invoice Date", "VendorInvoiceDate", "datetime"],
  ["Invoice Accepted Date", "InvoiceAcceptedDate", "datetime"],
  ["Handover Type", "HandoverType", "text"],
  ["Invoice Quantity", "InvoiceQuantity", "qty"],
  ["Invoice Amount", "InvoiceAmount", "money"],
];

const PAYOUT_COLUMNS = [
  ["Legal Entity Name", "LegalEntityName", "text"],
  ["Business Unit", "BusinessUnit", "text"],
  ["Vendor Id", "VendorId", "text"],
  ["Supplier Number", "SupplierNumber", "text"],
  ["Supplier Name", "SupplierName", "text"],
  ["Supplier Site", "SupplierSite", "text"],
  ["Bank Name", "BankName", "text"],
  ["Ifsc Code", "IfscCode", "text"],
  ["Bank Account Number", "BankAccountNumber", "text"],
  ["Po Number", "PoNumber", "text"],
  ["Invoice Number", "InvoiceNumber", "text!"],
  ["Original Invoice Number", "OriginalInvoiceNumber", "text"],
  ["Category", "Category", "text?"],
  ["Invoice Type", "InvoiceType", "text"],
  ["Invoice Date", "InvoiceDate", "date"],
  ["Invoice Approval Status", "InvoiceApprovalStatus", "text"],
  ["Invoice Amount", "InvoiceAmount", "money"],
  ["Erp Id", "ErpId", "text"],
  ["Due Date", "DueDate", "date?"],
  ["Currency", "Currency", "text"],
  ["Tds Amount", "TdsAmount", "money"],
  ["Unpaid Amount", "UnpaidAmount", "money"],
  ["Pay Group", "PayGroup", "text"],
  ["Check Number", "CheckNumber", "text!"],
  ["Check Status", "CheckStatus", "text"],
  ["Payment Date", "PaymentDate", "date"],
  ["Payment Amount", "PaymentAmount", "money!"],
  ["Payment Description", "PaymentDescription", "long"],
  ["Check Cleared Date", "CheckClearedDate", "date"],
  ["Zero Payment Number", "ZeroPaymentNumber", "text?"],
  ["Payment Bank Name", "PaymentBankName", "text?"],
  ["Utr Number", "UtrNumber", "text"],
  ["Bank Charges", "BankCharges", "money"],
  ["Bank Clearance Date", "BankClearanceDate", "date"],
  ["Bank Rejected Reason", "BankRejectedReason", "long"],
  ["Scf Nonscf", "ScfNonScf", "text"],
  ["Vendor Discount Amount", "VendorDiscountAmount", "money"],
  ["Vendor Net Payable", "VendorNetPayable", "money?"],
  ["Vendor Site Hold Flag", "VendorSiteHoldFlag", "text?"],
  ["Invoice Hold Flag", "InvoiceHoldFlag", "text?"],
];

// BUSY's "List of Sales Vouchers", the same file Label Printing reads.
const INVOICE_COLUMNS = [
  ["Date", "InvoiceDate", "date!"],
  ["PO NUMBER", "PoNumber", "text"],
  ["Docket No / Gr No", "DocketNo", "text"],
  ["TRANSPORTER", "Transporter", "text"],
  ["Vch/Bill No", "BillNo", "text!"],
  ["Particulars", "Particulars", "text"],
  ["Sku Code", "SkuCode", "text"],
  ["Item Details", "ItemDetails", "long!"],
  ["CASE / BOX", "Boxes", "qty"],
  ["Qty.", "Quantity", "decimal"],
  ["Unit", "Unit", "text"],
  ["Price", "Price", "decimal"],
  ["Amount", "Amount", "money"],
  ["AMT WITH GST", "AmountWithGst", "money"],
];

// BUSY's "List of Sales Return (Cr. Note) Vouchers": what came back, against which bill.
const RETURN_COLUMNS = [
  ["Date", "ReturnDate", "date!"],
  ["Vch/Bill No", "BillNo", "text!"],
  ["VIMP SALE BILL NO", "SaleBillNo", "text!"],
  ["Particulars", "Particulars", "text"],
  ["Item Details", "ItemDetails", "long!"],
  ["Qty.", "Quantity", "decimal"],
  ["Unit", "Unit", "text"],
  ["Price", "Price", "decimal"],
  ["Amount", "Amount", "money"],
];

// BUSY's purchase voucher list: what the company bought, from whom, line by line.
const PURCHASE_COLUMNS = [
  ["Date", "VoucherDate", "date!"],
  ["Vch/Bill No", "BillNo", "text!"],
  ["Particulars", "Particulars", "text!"],
  ["ITEM GROUP", "ItemGroup", "text"],
  ["Item Details", "ItemDetails", "long!"],
  ["Qty.", "Quantity", "decimal"],
  ["Unit", "Unit", "text"],
  ["Price", "Price", "decimal"],
  ["Amount", "Amount", "money"],
  ["GST AMT", "GstAmount", "money"],
];

const toColumns = (list) =>
  list.map(([heading, name, kind]) => ({
    heading,
    name,
    kind: kind.replace(/[!?]$/, ""),
    required: kind.endsWith("!"),
    optional: kind.endsWith("?"),
  }));

// BUSY's Stock Status, or a simple masters sheet. Headings are found by name,
// not by column order, and extra report columns are left unread.
const STOCK_COLUMNS = [
  ["Item Details", "ItemName", "text!"],
  ["Parent Group", "GroupName", "text!"],
  ["Unit", "UnitCode", "text!"],
  ["Price", "Price", "money!"],
  ["SKU CODE", "SkuCode", "text"],
  ["Pcs/case", "PcsPerCase", "qty"],
  ["Qty.", "Quantity", "decimal"],
];

// BUSY's "List of Receipt Vouchers". The last three are for the accountant to
// fill; whatever a file has there is replaced by what is found when viewed.
const RECEIPT_COLUMNS = [
  ["Date", "VoucherDate", "date!"],
  ["Vch/Bill No", "BillNo", "text!"],
  ["VIMP INV NO.", "InvoiceNo", "text"],
  ["Account", "Account", "text!"],
  ["Debit(Rs.)", "Debit", "money"],
  ["Credit(Rs.)", "Credit", "money"],
  ["LONG NARRATION", "Narration", "long"],
  // Spelt as the client's template has it.
  ["Paid Amoiunt in Bank", "PaidInBank", "text?"],
  ["UTR NO.", "UtrNo", "text?"],
  ["Diff", "Diff", "text?"],
];

/**
 * Table and column names here are the only text ever placed in the upload SQL.
 * Labels are the client's document names. `periodColumn`: the document's own
 * date. `key`: a later upload with the same values replaces the older rows.
 * `records`: what one and many of its records are called.
 */
export const DUMP_TYPES = {
  bank: {
    label: "Bank Statement - HDFC",
    records: ["entry", "entries"],
    table: "TrnDumpBankRow",
    columns: toColumns(BANK_COLUMNS),
    search: ["Narration", "RefNo"],
    periodColumn: "TxnDate",
    // Reference numbers repeat, but not together with the amounts and balance.
    key: ["TxnDate", "RefNo", "Withdrawal", "Deposit", "ClosingBalance"],
  },
  grn: {
    label: "IRN - Flipkart",
    records: ["IRN", "IRNs"],
    table: "TrnDumpGrnRow",
    columns: toColumns(GRN_COLUMNS),
    search: [
      "IrnId",
      "VendorInvoiceId",
      "InvoiceId",
      "OrderId",
      "WarehouseName",
    ],
    periodColumn: "IrnCreatedAt",
    key: ["IrnId"],
  },
  payout: {
    label: "VPR - Flipkart",
    records: ["payment", "payments"],
    table: "TrnDumpPayoutRow",
    columns: toColumns(PAYOUT_COLUMNS),
    search: ["InvoiceNumber", "CheckNumber", "UtrNumber", "PoNumber", "ErpId"],
    periodColumn: "PaymentDate",
    // One invoice can be paid in parts, each with its own check number.
    key: ["InvoiceNumber", "CheckNumber"],
  },
  invoice: {
    label: "Invoice",
    records: ["invoice", "invoices"],
    table: "TrnDumpInvoiceRow",
    columns: toColumns(INVOICE_COLUMNS),
    search: ["BillNo", "PoNumber", "DocketNo", "SkuCode", "Particulars"],
    periodColumn: "InvoiceDate",
    // An invoice sent again replaces all of its earlier item lines.
    key: ["BillNo"],
    // The cells a voucher's later lines leave blank, and the Total line's sums.
    vouchers: {
      cells: 6,
      totalRequired: true,
      totals: [
        ["Boxes", 1],
        ["Quantity", 1000],
        ["Amount", 100],
        ["AmountWithGst", 100],
      ],
    },
    // Viewed one row per invoice; its item lines open on request.
    group: {
      key: "BillNo",
      header: [
        "InvoiceDate",
        "Particulars",
        "PoNumber",
        "DocketNo",
        "Transporter",
      ],
      sums: ["Boxes", "Quantity", "Amount", "AmountWithGst"],
    },
  },
  return: {
    label: "Sales Return",
    records: ["return", "returns"],
    table: "TrnDumpReturnRow",
    columns: toColumns(RETURN_COLUMNS),
    search: ["BillNo", "SaleBillNo", "Particulars", "ItemDetails"],
    periodColumn: "ReturnDate",
    // A return sent again replaces all of its earlier item lines.
    key: ["BillNo"],
    vouchers: {
      cells: 4,
      totalRequired: true,
      totals: [
        ["Quantity", 1000],
        ["Amount", 100],
      ],
    },
  },
  purchase: {
    label: "Purchase Voucher",
    records: ["voucher", "vouchers"],
    table: "TrnDumpPurchaseRow",
    columns: toColumns(PURCHASE_COLUMNS),
    search: ["BillNo", "Particulars", "ItemDetails", "ItemGroup"],
    periodColumn: "VoucherDate",
    // Suppliers number their bills alone, so the bill needs its supplier. A
    // voucher sent again replaces all of its earlier lines.
    key: ["Particulars", "BillNo"],
    vouchers: {
      cells: 3,
      totalRequired: false,
      totals: [
        ["Quantity", 1000],
        ["Amount", 100],
        ["GstAmount", 100],
      ],
    },
  },
  receipt: {
    label: "Receipt Voucher",
    records: ["voucher", "vouchers"],
    table: "TrnDumpReceiptRow",
    columns: toColumns(RECEIPT_COLUMNS),
    search: ["BillNo", "InvoiceNo", "Account", "Narration"],
    periodColumn: "VoucherDate",
    // A voucher sent again replaces all of its earlier lines.
    key: ["BillNo"],
    vouchers: {
      cells: 2,
      totalRequired: true,
      totalIn: "Account",
      totals: [
        ["Debit", 100],
        ["Credit", 100],
      ],
    },
    // Columns worked out when viewed, and shown as these kinds.
    filled: { PaidInBank: "money", UtrNo: "text", Diff: "money" },
  },
  stock: {
    label: "Stock Status",
    records: ["item", "items"],
    table: "TrnDumpStockRow",
    columns: toColumns(STOCK_COLUMNS),
    search: ["ItemName", "GroupName", "SkuCode", "UnitCode"],
    // A later file with the same item name replaces that item's earlier row.
    key: ["ItemName"],
    // Headings sit under a letterhead and may include extra BUSY columns.
    looseHeadings: true,
  },
};

/** Text only: hasOwn would turn a list like ["grn"] into "grn". */
export const isTypeKey = (key) =>
  typeof key === "string" && Object.hasOwn(DUMP_TYPES, key);

/** The type's definition if its files can be uploaded, else null. */
export const readyType = (key) =>
  isTypeKey(key) && DUMP_TYPES[key].columns ? DUMP_TYPES[key] : null;
