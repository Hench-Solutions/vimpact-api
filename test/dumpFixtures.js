// Made-up workbooks laid out like the three real exports. Never put real data here.
import * as XLSX from "xlsx";

/** Excel's own date number for a calendar date and time, with no time zone. */
export const serial = (y, m, d, h = 0, min = 0, s = 0) =>
  Date.UTC(y, m - 1, d, h, min, s) / 86_400_000 + 25569;

export function workbook(grid, bookType = "xlsx", sheetName = "Sheet1") {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(grid), sheetName);
  return XLSX.write(wb, { type: "buffer", bookType });
}

export const BANK_HEADERS = [
  "Date",
  "Narration",
  "Chq./Ref.No.",
  "Value Dt",
  "Withdrawal Amt.",
  "Deposit Amt.",
  "Closing Balance",
];

const STARS = Array(7).fill("********");

/** Opening 1000; three entries; the first two share a reference number. */
export const BANK_ENTRIES = [
  [
    "01/10/26",
    "TEST TRANSFER ONE",
    "REF000000000001",
    "01/10/26",
    200,
    "",
    800,
  ],
  ["01/10/26", "TEST CHARGE", "REF000000000001", "02/10/26", 0.5, "", 799.5],
  [
    "03/10/26",
    "TEST RECEIPT",
    "0000000000000042",
    "03/10/26",
    "",
    5000.25,
    5799.75,
  ],
];

export function bankGrid({
  entries = BANK_ENTRIES,
  opening = 1000,
  debits = 200.5,
  credits = 5000.25,
  closing = 5799.75,
  drCount = 2,
  crCount = 1,
  summary = true,
} = {}) {
  return [
    ["TEST BANK Ltd.    Page No .: 1    Statement of accounts"],
    ["", "", "", "", "Account No :00000000001234 Test Customer"],
    ["Statement From : 01/10/2026 To : 26/11/2026"],
    [],
    STARS,
    BANK_HEADERS,
    STARS,
    ...entries,
    [],
    STARS,
    ["********"],
    ...(summary ?
      [
        ["STATEMENT SUMMARY :-"],
        ["Opening Balance", "", "", "", "Debits", "Credits", "Closing Bal"],
        [opening, "", "", "", debits, credits, closing],
        [],
        ["", "", "", "", "Dr Count", "Cr Count"],
        ["", "", "", "", drCount, crCount],
      ]
    : []),
    ["--- End Of Statement ---"],
  ];
}

export const GRN_HEADERS = [
  "Super Category",
  "Category",
  "Vertical",
  "Receive Completed Remark",
  "Invoice Quantity Difference",
  "Tenant ID",
  "Tenant Name",
  "Vendor Site Name",
  "Vendor Site OUID",
  "Warehouse Name",
  "Warehouse OUID",
  "Order ID",
  "Consignment ID",
  "IRN ID",
  "IRN Status",
  "Inventory Type",
  "Marketplace",
  "Movement Type",
  "Doc ID",
  "IRN Created At Date",
  "Received Quantity",
  "Rejected Quantity",
  "Rejection Reason",
  "QC Still Unresolved Quantity",
  "Vendor Invoice ID",
  "Invoice ID",
  "Vendor Invoice Date",
  "Invoice Accepted Date",
  "Handover Type",
  "Invoice Quantity",
  "Invoice Amount",
];

export function grnRow(changes = {}) {
  const row = {
    "Super Category": "Test",
    Category: "Test goods",
    "IRN ID": "IRNTEST000000001",
    "IRN Status": "Completed",
    "Doc ID": 1234567,
    "IRN Created At Date": serial(2026, 11, 25, 23, 24, 42),
    "Received Quantity": 100,
    "Rejected Quantity": 2,
    "QC Still Unresolved Quantity": 0,
    "Vendor Invoice ID": "TST/0001/2627-01",
    "Vendor Invoice Date": serial(2026, 11, 14),
    "Invoice Quantity": 102,
    "Invoice Amount": 15000,
    ...changes,
  };
  return GRN_HEADERS.map((h) => row[h] ?? "");
}

export const PAYOUT_HEADERS = [
  "Legal Entity Name",
  "Business Unit",
  "Vendor Id",
  "Supplier Number",
  "Supplier Name",
  "Supplier Site",
  "Bank Name",
  "Ifsc Code",
  "Bank Account Number",
  "Po Number",
  "Invoice Number",
  "Original Invoice Number",
  "Invoice Type",
  "Invoice Date",
  "Invoice Approval Status",
  "Invoice Amount",
  "Erp Id",
  "Currency",
  "Tds Amount",
  "Unpaid Amount",
  "Pay Group",
  "Check Number",
  "Check Status",
  "Payment Date",
  "Payment Amount",
  "Payment Description",
  "Check Cleared Date",
  "Zero Payment Number",
  "Utr Number",
  "Bank Charges",
  "Bank Clearance Date",
  "Bank Rejected Reason",
  "Scf Nonscf",
  "Vendor Discount Amount",
  "Vendor Net Payable",
];

export function payoutRow(changes = {}) {
  const row = {
    "Legal Entity Name": "Test Buyer",
    "Bank Account Number": "00000000001234",
    "Invoice Number": "20261001-1000000-TST/0001/2627-01",
    "Invoice Type": "STANDARD",
    "Invoice Date": serial(2026, 9, 8),
    "Invoice Amount": 15000.1,
    "Check Number": "0000000123",
    "Payment Date": serial(2026, 10, 15),
    "Payment Amount": 7000.150000000001,
    "Tds Amount": -14.999999999999998,
    ...changes,
  };
  return PAYOUT_HEADERS.map((h) => row[h] ?? "");
}

export const INVOICE_HEADERS = [
  "Date",
  "PO NUMBER",
  "Docket No / Gr No",
  "TRANSPORTER",
  "Vch/Bill No",
  "Particulars",
  "Sku Code",
  "Item Details",
  "CASE / BOX",
  "Qty.",
  "Unit",
  "Price",
  "Amount",
  "AMT WITH GST",
];

/** Two invoices; the first has a second item line that leaves the invoice cells blank. */
export const INVOICE_LINES = [
  [
    serial(2026, 10, 1),
    "PO-TEST-1",
    "DK1",
    "TEST CARRIER",
    "INV/001",
    "TEST PARTY ONE",
    "SKU1",
    "TEST ITEM ONE",
    2,
    10,
    "Pcs",
    12.5,
    125,
    147.5,
  ],
  [
    "",
    "",
    "",
    "",
    "",
    "",
    "SKU2",
    "TEST ITEM TWO",
    1,
    4,
    "Pcs",
    30,
    120,
    141.6,
  ],
  [
    serial(2026, 10, 3),
    "PO-TEST-2",
    "DK2",
    "TEST CARRIER",
    "INV/002",
    "TEST PARTY TWO",
    "SKU1",
    "TEST ITEM ONE",
    3,
    2.5,
    "Kg",
    40,
    100,
    118,
  ],
];

const totalLine = (lines) => {
  const sum = (i) =>
    Math.round(lines.reduce((s, line) => s + (line[i] || 0), 0) * 1000) / 1000;
  return [
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "Total",
    sum(8),
    sum(9),
    "",
    "",
    sum(12),
    sum(13),
  ];
};

export const RETURN_HEADERS = [
  "Date",
  "Vch/Bill No",
  "VIMP SALE BILL NO",
  "Particulars",
  "Item Details",
  "Qty.",
  "Unit",
  "Price",
  "Amount",
];

/** Laid out like BUSY's sales return list: a return's later lines are blank. */
export const returnGrid = (
  total = ["", "", "", "", "Total", 14, "", "", 240],
) => [
  ["List of Sales Return (Cr. Note) Vouchers"],
  RETURN_HEADERS,
  [
    serial(2026, 11, 20),
    "SR-T/1",
    "INV/001",
    "TEST PARTY ONE",
    "TEST ITEM ONE",
    10,
    "PCS",
    12,
    120,
  ],
  ["", "", "", "", "TEST ITEM TWO", 4, "PCS", 30, 120],
  [],
  total,
];

export const PURCHASE_HEADERS = [
  "Date",
  "Vch/Bill No",
  "Particulars",
  "ITEM GROUP",
  "Item Details",
  "Qty.",
  "Unit",
  "Price",
  "Amount",
  "GST AMT",
];

/** As the purchase export has them: a bill's later lines are blank, a day may be text. */
export const PURCHASE_LINES = [
  [
    serial(2026, 11, 2),
    "P/1",
    "TEST SUPPLIER ONE",
    "PACKING",
    "TEST LABEL",
    100,
    "PCS",
    1.4,
    140,
    25.2,
  ],
  [" ", " ", " ", "PACKING", "TEST CAP", 50, "PCS", 0.6, 30, 5.4],
  [
    "18-11-2026",
    1820,
    "TEST SUPPLIER TWO",
    "RAW",
    "TEST SODA",
    10,
    "KG",
    50,
    500,
    90,
  ],
];

/** Laid out like BUSY's "List of Purchase Vouchers": headings, then lines. */
export const purchaseGrid = (lines = PURCHASE_LINES, after = []) => [
  PURCHASE_HEADERS,
  ...lines,
  ...after,
];

/** Laid out like BUSY's "List of Sales Vouchers": title lines, headings, items, Total. */
export function invoiceGrid({
  lines = INVOICE_LINES,
  total = totalLine(lines),
  after = [],
} = {}) {
  return [
    ["TEST TRADERS"],
    ["List of Sales Vouchers"],
    [],
    [],
    ["1-Oct-2026 to 31-Oct-2026", "", "", "", "", "", "", "Page 1"],
    INVOICE_HEADERS,
    ...lines,
    [],
    total,
    ...after,
  ];
}

export const RECEIPT_HEADERS = [
  "Date",
  "Vch/Bill No",
  "VIMP INV NO.",
  "Account",
  "Debit(Rs.)",
  "Credit(Rs.)",
  "LONG NARRATION",
  "Paid Amoiunt in Bank",
  "UTR NO.",
  "Diff",
];

/** One voucher: two invoices received, then the bank line with their total. */
export const RECEIPT_LINES = [
  [
    serial(2026, 10, 3),
    "RECP/1/26-27",
    "VIJ/1/2026-27",
    "FLIPKART TEST (ONE)",
    0,
    4000,
    "TEST NARRATION",
  ],
  ["", "", "VIJ/2/2026-27", "FLIPKART TEST (TWO)", 0, 1000.25],
  ["", "", "", "HDFC Bank A/C TEST", 5000.25, 0],
];

/** Laid out like BUSY's "List of Receipt Vouchers": title, headings, Total. */
export const receiptGrid = (
  lines = RECEIPT_LINES,
  headers = RECEIPT_HEADERS,
) => [
  ["List of Receipt Vouchers"],
  headers,
  ...lines,
  [],
  [
    "",
    "",
    "",
    "Total",
    lines.reduce((sum, line) => sum + line[4], 0),
    lines.reduce((sum, line) => sum + line[5], 0),
  ],
];
