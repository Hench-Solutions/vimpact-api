import { describe, expect, test } from "bun:test";
import * as XLSX from "xlsx";

import { DumpFileError, readDump } from "../src/services/dumps/readDump.js";
import {
  BANK_ENTRIES,
  bankGrid,
  GRN_HEADERS,
  grnRow,
  INVOICE_LINES,
  invoiceGrid,
  PAYOUT_HEADERS,
  payoutRow,
  PURCHASE_LINES,
  purchaseGrid,
  returnGrid,
  serial,
  workbook,
} from "./dumpFixtures.js";

const bank = (options) => readDump("bank", workbook(bankGrid(options), "xls"));
const grn = (...rows) =>
  readDump("grn", workbook([GRN_HEADERS, ...rows], "xlsx", "c7df1c872d"));
const payout = (...rows) =>
  readDump("payout", workbook([PAYOUT_HEADERS, ...rows]));
const invoice = (options) =>
  readDump("invoice", workbook(invoiceGrid(options)));

const purchase = (...args) =>
  readDump("purchase", workbook(purchaseGrid(...args)));

/** The rejection's message and details as one string. */
function rejection(read) {
  try {
    read();
  } catch (err) {
    if (!(err instanceof DumpFileError)) throw err;
    return [err.message, ...err.details].join(" | ");
  }
  throw new Error("the file was accepted");
}

describe("sales vouchers", () => {
  /** An item line with its invoice number, amount and "AMT WITH GST" replaced. */
  const line = (bill, amount, withGst = "") =>
    INVOICE_LINES[0].map((cell, i) =>
      i === 4 ? bill
      : i === 12 ? amount
      : i === 13 ? withGst
      : cell,
    );

  test("sales returns listed in the file are not saved as invoices", () => {
    const { rows } = invoice({
      lines: [line("INV/001", 100, 118), line("SR-INV/1", -50)],
    });
    expect(rows.map((r) => r.BillNo)).toEqual(["INV/001"]);
  });

  test("a file holding only sales returns is refused", () => {
    expect(rejection(() => invoice({ lines: [line("SR-INV/1", -50)] }))).toBe(
      "This file has only sales returns (SR-), no invoices. Upload it as Sales Return.",
    );
  });

  test("a blank amount with GST is filled, adding up to 18% on the invoice", () => {
    const { rows } = invoice({
      lines: [
        line("INV/001", 0.25),
        line("INV/001", 0.25),
        line("INV/002", 10, 99),
      ],
    });
    // 0.50 + 18% = 0.59; each line rounded alone would give 0.60.
    expect(rows.map((r) => r.AmountWithGst)).toEqual([0.3, 0.29, 99]);
  });
});

describe("bank statement", () => {
  test("reads the entries from an old-format .xls, below the letterhead", () => {
    const result = bank();
    expect(result.rows).toHaveLength(3);
    expect(result.rows[0]).toEqual({
      ExcelRow: 8,
      TxnDate: "2026-10-01",
      Narration: "TEST TRANSFER ONE",
      RefNo: "REF000000000001",
      ValueDate: "2026-10-01",
      Withdrawal: 200,
      Deposit: null,
      ClosingBalance: 800,
    });
    expect(result.rows[2].RefNo).toBe("0000000000000042");
  });

  test("dates are day first, and the period and balances come from the file", () => {
    const result = bank();
    expect(result.rows[1].ValueDate).toBe("2026-10-02");
    expect(result.summary).toEqual({
      periodFrom: "2026-10-01",
      periodTo: "2026-11-26",
      accountLast4: "1234",
      openingBalance: 1000,
      closingBalance: 5799.75,
    });
    // Only the last four digits of the account are kept anywhere.
    expect(JSON.stringify(result)).not.toContain("00000000001234");
  });

  test("a missing entry breaks the running balance, with the figures", () => {
    const entries = [BANK_ENTRIES[0], BANK_ENTRIES[2]];
    expect(rejection(() => bank({ entries }))).toBe(
      "Row 9: the closing balance is 5,799.75, but the line before it and this line's amounts give 5,800.25. A line above it may be missing or changed. Nothing was saved.",
    );
  });

  test("lines removed from the end: the last balance and the summary are both named", () => {
    const entries = BANK_ENTRIES.slice(0, 2);
    expect(rejection(() => bank({ entries }))).toBe(
      "The last entry's balance is 799.50, but the statement summary's closing balance is 5,799.75. Lines may have been removed from the end or changed. Nothing was saved.",
    );
  });

  test("a first entry that does not follow the opening balance is refused", () => {
    expect(rejection(() => bank({ opening: 900 }))).toMatch(
      /Row 8: .*opening balance/i,
    );
  });

  test("wrong totals or counts are refused with both figures", () => {
    expect(rejection(() => bank({ debits: 1 }))).toBe(
      "The withdrawals add up to 200.50, but the statement summary's Debits are 1.00. Nothing was saved.",
    );
    expect(rejection(() => bank({ crCount: 7 }))).toBe(
      "The file has 2 withdrawals and 1 deposit, but the statement summary counts 2 and 7. Nothing was saved.",
    );
  });

  test("a statement without its summary is refused", () => {
    expect(rejection(() => bank({ summary: false }))).toMatch(/summary/i);
  });

  test("an unreadable row in the middle is not silently dropped", () => {
    const entries = [
      BANK_ENTRIES[0],
      ["??", "broken"],
      ...BANK_ENTRIES.slice(1),
    ];
    expect(rejection(() => bank({ entries }))).toMatch(/Row 9/);
  });

  test("an impossible date is refused with its row", () => {
    const entries = [
      ["31/02/26", ...BANK_ENTRIES[0].slice(1)],
      ...BANK_ENTRIES.slice(1),
    ];
    expect(rejection(() => bank({ entries }))).toMatch(/Row 8: Date/);
  });
});

describe("GRN", () => {
  test("reads the first sheet whatever it is called, keeping the file's own times", () => {
    const { rows, summary } = grn(
      grnRow(),
      grnRow({
        "IRN ID": "IRNTEST000000002",
        "IRN Created At Date": serial(2026, 10, 1, 0, 0, 1),
      }),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      ExcelRow: 2,
      IrnId: "IRNTEST000000001",
      DocId: "1234567",
      IrnCreatedAt: "2026-11-25 23:24:42",
      VendorInvoiceDate: "2026-11-14 00:00:00",
      ReceivedQuantity: 100,
      InvoiceAmount: 15000,
      OrderId: null,
    });
    expect(summary).toEqual({
      periodFrom: "2026-10-01",
      periodTo: "2026-11-25",
    });
  });

  test("NA in a number column is blank", () => {
    const { rows } = grn(
      grnRow({ "Received Quantity": "NA", "Rejected Quantity": "NA" }),
    );
    expect(rows[0].ReceivedQuantity).toBeNull();
    expect(rows[0].RejectedQuantity).toBeNull();
  });

  test('the word "null" in a number column is blank too', () => {
    const { rows } = grn(grnRow({ "Invoice Quantity Difference": "null" }));
    expect(rows[0].InvoiceQuantityDifference).toBeNull();
  });

  test("text in a number column is refused with row and column", () => {
    expect(
      rejection(() => grn(grnRow({ "Invoice Amount": "twelve" }))),
    ).toMatch(/Row 2: Invoice Amount/);
  });

  test("a row without an IRN ID is refused", () => {
    expect(rejection(() => grn(grnRow({ "IRN ID": "" })))).toMatch(
      /Row 2: IRN ID/,
    );
  });

  test("text too long for its column is refused, not cut", () => {
    expect(
      rejection(() => grn(grnRow({ "Order ID": "x".repeat(201) }))),
    ).toMatch(/Row 2: Order ID/);
  });
});

describe("vendor payout", () => {
  test("split payments stay separate and money is rounded to 2 places", () => {
    const { rows, summary } = payout(
      payoutRow(),
      payoutRow({
        "Check Number": "0000000124",
        "Payment Date": serial(2026, 11, 20),
      }),
    );
    expect(rows.map((r) => r.CheckNumber)).toEqual([
      "0000000123",
      "0000000124",
    ]);
    expect(rows[0]).toMatchObject({
      PaymentAmount: 7000.15,
      TdsAmount: -15,
      InvoiceAmount: 15000.1,
      InvoiceDate: "2026-09-08",
      PaymentDate: "2026-10-15",
      CheckClearedDate: null,
    });
    expect(summary).toEqual({
      periodFrom: "2026-10-15",
      periodTo: "2026-11-20",
    });
  });

  test("the newer report, with other columns, is read too", () => {
    const old = ["Zero Payment Number", "Vendor Net Payable"];
    const added = {
      "Invoice Type": "Category",
      Currency: "Due Date",
      "Utr Number": "Payment Bank Name",
    };
    const layout = (row) =>
      PAYOUT_HEADERS.flatMap((h, i) =>
        old.includes(h) ? []
        : added[h] ? [added[h], h].map((x) => (row ? (row[x] ?? row[i]) : x))
        : [row ? row[i] : h],
      );
    const row = Object.assign(payoutRow({ "Utr Number": "UTR1" }), {
      Category: "Goods",
      "Due Date": "24-06-2026",
      "Payment Bank Name": "ZERO BANK ACC",
    });
    const read = (headers) =>
      readDump(
        "payout",
        workbook([
          [...headers, "Vendor Site Hold Flag", "Invoice Hold Flag"],
          [...layout(row), "N", "Y"],
        ]),
      ).rows[0];
    expect(read(layout())).toMatchObject({
      Category: "Goods",
      InvoiceType: "STANDARD",
      DueDate: "2026-06-24",
      PaymentBankName: "ZERO BANK ACC",
      UtrNumber: "UTR1",
      InvoiceHoldFlag: "Y",
      PaymentAmount: 7000.15,
    });
    // A column in the wrong place is still refused.
    expect(rejection(() => read(layout().toReversed()))).toMatch(/headings/);
  });

  test("a payment row needs its invoice, check number and amount", () => {
    for (const column of ["Invoice Number", "Check Number", "Payment Amount"])
      expect(rejection(() => payout(payoutRow({ [column]: "" })))).toContain(
        `Row 2: ${column}`,
      );
  });
});

describe("sales return", () => {
  test("every line gets its return's date, number and sale bill; the Total must agree", () => {
    const { rows, summary } = readDump("return", workbook(returnGrid()));
    expect(rows[1]).toMatchObject({
      ReturnDate: "2026-11-20",
      BillNo: "SR-T/1",
      SaleBillNo: "INV/001",
      ItemDetails: "TEST ITEM TWO",
      Quantity: 4,
      Amount: 120,
    });
    expect(summary.periodFrom).toBe("2026-11-20");
    const wrong = ["", "", "", "", "Total", 14, "", "", 241];
    expect(
      rejection(() => readDump("return", workbook(returnGrid(wrong)))),
    ).toMatch(/Amount.*Total/);
  });
});

describe("purchase voucher", () => {
  test("every line gets its voucher's date, bill and supplier; the date may be text or a day number", () => {
    const { rows, summary } = purchase();
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({
      ExcelRow: 3,
      VoucherDate: "2026-11-02",
      BillNo: "P/1",
      Particulars: "TEST SUPPLIER ONE",
      ItemGroup: "PACKING",
      ItemDetails: "TEST CAP",
      Quantity: 50,
      Amount: 30,
      GstAmount: 5.4,
    });
    // A bill number typed as a number is kept as text; "dd-mm-yyyy" is day first.
    expect(rows[2]).toMatchObject({
      BillNo: "1820",
      VoucherDate: "2026-11-18",
    });
    expect(summary).toMatchObject({
      periodFrom: "2026-11-02",
      periodTo: "2026-11-18",
    });
  });

  test("a line with no voucher above it is refused", () => {
    expect(rejection(() => purchase(PURCHASE_LINES.slice(1)))).toMatch(
      /Row 2: .*no invoice number/,
    );
  });

  test("a date that is not a date is refused", () => {
    const lines = [["31-02-2026", ...PURCHASE_LINES[0].slice(1)]];
    expect(rejection(() => purchase(lines))).toMatch(/Date is not a date/);
  });

  test("a Total line is not needed, but if there is one it must add up", () => {
    const total = ["", "", "", "", "Total", 160, "", "", 670, 120.6];
    expect(purchase(PURCHASE_LINES, [total]).rows).toHaveLength(3);
    const wrong = total.map((cell, i) => (i === 8 ? 1 : cell));
    expect(rejection(() => purchase(PURCHASE_LINES, [wrong]))).toMatch(
      /Amount.*Total/,
    );
  });
});

describe("invoice", () => {
  test("every item line gets its invoice's date, PO, docket, transporter, bill and party", () => {
    const { rows, summary } = invoice();
    expect(rows).toHaveLength(3);
    expect(rows[1]).toMatchObject({
      ExcelRow: 8,
      InvoiceDate: "2026-10-01",
      PoNumber: "PO-TEST-1",
      DocketNo: "DK1",
      Transporter: "TEST CARRIER",
      BillNo: "INV/001",
      Particulars: "TEST PARTY ONE",
      SkuCode: "SKU2",
      ItemDetails: "TEST ITEM TWO",
      Boxes: 1,
      Quantity: 4,
      Amount: 120,
      AmountWithGst: 141.6,
    });
    expect(rows[2]).toMatchObject({ BillNo: "INV/002", Quantity: 2.5 });
    expect(summary).toMatchObject({
      periodFrom: "2026-10-01",
      periodTo: "2026-10-03",
    });
  });

  test("an item line with no invoice above it is refused", () => {
    expect(rejection(() => invoice({ lines: INVOICE_LINES.slice(1) }))).toMatch(
      /Row 7: .*no invoice/,
    );
  });

  test("a file without its Total line is refused", () => {
    expect(rejection(() => invoice({ total: [] }))).toMatch(/Total line/);
  });

  test("lines that do not add up to the Total line are refused", () => {
    const total = [
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "Total",
      7,
      16.5,
      "",
      "",
      345,
      407.1,
    ];
    expect(rejection(() => invoice({ total }))).toMatch(/CASE \/ BOX.*Total/);
  });

  test("a value below the Total line is refused", () => {
    expect(rejection(() => invoice({ after: [["", "late"]] }))).toMatch(
      /Row 12: .*below the Total/,
    );
  });

  test("a quantity may have 3 decimal places, not 4", () => {
    const line = (qty) => [
      [...INVOICE_LINES[0].slice(0, 9), qty, ...INVOICE_LINES[0].slice(10)],
    ];
    expect(invoice({ lines: line(1.255) }).rows[0].Quantity).toBe(1.255);
    expect(rejection(() => invoice({ lines: line(1.2555) }))).toMatch(
      /Qty\. has more than 3 decimal places/,
    );
  });
});

describe("any file", () => {
  test("a changed heading is refused and named", () => {
    const headers = PAYOUT_HEADERS.map((h) => (h === "Utr Number" ? "UTR" : h));
    const text = rejection(() =>
      readDump("payout", workbook([headers, payoutRow()])),
    );
    expect(text).toMatch(/Utr Number/);
    expect(text).toMatch(/UTR/);
  });

  test("the wrong type's file is refused", () => {
    expect(
      rejection(() => readDump("grn", workbook([PAYOUT_HEADERS, payoutRow()]))),
    ).toMatch(/heading/i);
  });

  test("headings with no rows are refused", () => {
    expect(rejection(() => grn())).toMatch(/no rows/i);
  });

  test("a file that is not a workbook is refused", () => {
    expect(
      rejection(() =>
        readDump("grn", Buffer.from("PK\u0003\u0004 not really a zip")),
      ),
    ).toMatch(/Excel/);
    expect(
      rejection(() => readDump("grn", Buffer.from("IRN ID,Order ID\n1,2"))),
    ).toMatch(/Excel/);
  });

  test("more rows than the limit are refused", () => {
    const rows = Array.from({ length: 6 }, (_, i) =>
      grnRow({ "IRN ID": `IRN${i}` }),
    );
    expect(
      rejection(() =>
        readDump("grn", workbook([GRN_HEADERS, ...rows]), { maxRows: 5 }),
      ),
    ).toMatch(/at most 5/);
  });

  test("blank lines between rows are skipped and row numbers stay true", () => {
    const { rows } = grn(
      grnRow(),
      [],
      grnRow({ "IRN ID": "IRNTEST000000002" }),
    );
    expect(rows.map((r) => r.ExcelRow)).toEqual([2, 4]);
  });
});

describe("awkward workbooks", () => {
  /** One good GRN row, after `edit` has changed the sheet. */
  const edited = (edit, bookType = "xlsx") => {
    const sheet = XLSX.utils.aoa_to_sheet([GRN_HEADERS, grnRow()]);
    edit(sheet);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "s");
    return XLSX.write(book, { type: "buffer", bookType });
  };
  const stray = (ref, range) => (sheet) => {
    sheet[ref] = { t: "s", v: " " };
    sheet["!ref"] = range;
  };

  test("a stray blank cell far right and down does not make the reader walk the whole grid", () => {
    const bytes = edited(stray("XFD2000", "A1:XFD2000"));
    const started = performance.now(); // reading only: building it is slow too
    expect(readDump("grn", bytes).rows).toHaveLength(1);
    expect(performance.now() - started).toBeLessThan(2000);
  }, 60_000);

  test("blank cells far below the rows do not count as rows", () => {
    expect(
      readDump("grn", edited(stray("A20000", "A1:AE20000"))).rows,
    ).toHaveLength(1);
  });

  test("a stray blank cell at row 60000 is ignored", () => {
    expect(
      readDump("grn", edited(stray("A60000", "A1:AE60000"))).rows,
    ).toHaveLength(1);
  });

  const amountColumn = XLSX.utils.encode_col(
    GRN_HEADERS.indexOf("Invoice Amount"),
  );
  test.each(["xlsx", "xls"])(
    "an Excel error in a %s cell is refused, never saved as blank",
    (bookType) => {
      const bytes = edited((sheet) => {
        sheet[`${amountColumn}2`] = { t: "e", v: 42, w: "#N/A" };
      }, bookType);
      expect(rejection(() => readDump("grn", bytes))).toMatch(
        /Row 2: Invoice Amount has an Excel error \(#N\/A\)/,
      );
    },
  );

  test("an Excel error in a text cell is refused too", () => {
    const bytes = edited((sheet) => {
      sheet.A2 = { t: "e", v: 15, w: "#VALUE!" };
    });
    expect(rejection(() => readDump("grn", bytes))).toMatch(
      /Row 2: Super Category has an Excel error/,
    );
  });

  test("a workbook that unzips to far more than a report could is not opened", () => {
    const huge = "a".repeat(30_000);
    const sheet = XLSX.utils.aoa_to_sheet(
      Array.from({ length: 4000 }, () => [huge]),
    );
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "s");
    const bytes = XLSX.write(book, {
      type: "buffer",
      bookType: "xlsx",
      compression: true,
    });
    expect(bytes.length).toBeLessThan(5 * 1024 * 1024);
    expect(rejection(() => readDump("grn", bytes))).toMatch(
      /too large once opened/,
    );
  }, 30_000);

  test("a missing heading row mentions that only the first sheet is read", () => {
    expect(
      rejection(() => readDump("grn", workbook([["Cover page"]]))),
    ).toMatch(/first sheet/);
  });
});

describe("nothing in a file is left out without saying so", () => {
  const sheets = (list) => {
    const book = XLSX.utils.book_new();
    for (const [name, grid] of list)
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(grid), name);
    return XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  };
  const rows = [GRN_HEADERS, grnRow()];

  test("data on another sheet is refused, naming the sheet", () => {
    const bytes = sheets([
      ["October", rows],
      ["November", rows],
    ]);
    expect(rejection(() => readDump("grn", bytes))).toMatch(/sheet "November"/);
  });

  test("empty or blank extra sheets are fine", () => {
    const bytes = sheets([
      ["data", rows],
      ["Sheet2", []],
      ["Sheet3", [[" "]]],
    ]);
    expect(readDump("grn", bytes).rows).toHaveLength(1);
  });

  test.each([
    ["just past the last heading", GRN_HEADERS.length],
    ["far to the right", 103],
  ])("a value %s is refused, naming the cell", (_, column) => {
    const row = grnRow();
    row[column] = "extra";
    const letter = XLSX.utils.encode_col(column);
    expect(rejection(() => grn(row.map((v) => v ?? "")))).toContain(
      `Row 2: there is a value in column ${letter}, which has no heading.`,
    );
  });

  test("every row is read even if the sheet says it is shorter", () => {
    const book = XLSX.utils.book_new();
    const all = ["IRNA", "IRNB", "IRNC"].map((id) => grnRow({ "IRN ID": id }));
    XLSX.utils.book_append_sheet(
      book,
      XLSX.utils.aoa_to_sheet([GRN_HEADERS, ...all]),
      "s",
    );
    // Written uncompressed, so the size the sheet claims can be changed in place.
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    const real = '<dimension ref="A1:AE4"/>';
    const at = bytes.indexOf(real);
    expect(at).toBeGreaterThan(0);
    bytes.write('<dimension ref="A1:AE2"/>', at);
    expect(readDump("grn", bytes).rows.map((r) => r.IrnId)).toEqual([
      "IRNA",
      "IRNB",
      "IRNC",
    ]);
  });

  test("a value far below the rows is read as a row, not skipped", () => {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    sheet.A60000 = { t: "s", v: "late" };
    sheet["!ref"] = "A1:AE60000";
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "s");
    const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
    expect(rejection(() => readDump("grn", bytes))).toMatch(
      /Row 60000: IRN ID is missing/,
    );
  });

  test("a bank entry typed below the summary is refused", () => {
    const grid = [
      ...bankGrid(),
      ["05/10/26", "late", "X", "05/10/26", 5, "", 1],
    ];
    expect(rejection(() => readDump("bank", workbook(grid, "xls")))).toMatch(
      new RegExp(`Row ${grid.length}: .*below the statement summary`),
    );
  });

  test.each([12.345, -0.001, 3000000000.129])(
    "an amount of %p is refused rather than rounded",
    (amount) => {
      expect(
        rejection(() => payout(payoutRow({ "Payment Amount": amount }))),
      ).toMatch(/Row 2: Payment Amount has more than 2 decimal places/);
    },
  );

  test("the tiny errors a computer adds to an amount are not extra decimals", () => {
    const { rows: read } = payout(
      payoutRow({
        "Payment Amount": 7000.150000000001,
        "Tds Amount": -14.999999999999998,
        "Invoice Amount": 3000000000.07,
        "Bank Charges": 0.1 + 0.2,
      }),
    );
    expect(read[0]).toMatchObject({
      PaymentAmount: 7000.15,
      TdsAmount: -15,
      InvoiceAmount: 3000000000.07,
      BankCharges: 0.3,
    });
  });

  test("too many rows: the whole file is refused, with the count and what to do", () => {
    const many = Array.from({ length: 9 }, (_, i) =>
      grnRow({ "IRN ID": `IRN${i}` }),
    );
    const text = rejection(() =>
      readDump("grn", workbook([GRN_HEADERS, ...many]), { maxRows: 5 }),
    );
    expect(text).toMatch(/has 9 rows/);
    expect(text).toMatch(/at most 5/);
    expect(text).toMatch(/split/i);
  });
});

test("an old-format .xls has a lower size limit, however it is named", () => {
  // The first bytes of an .xls, then more than 10 MB.
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0]);
  expect(() => readDump("bank", bytes)).toThrow(
    /\.xls file can be at most 10 MB.*\.xlsx/,
  );
});
