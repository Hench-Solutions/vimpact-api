import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import * as db from "./fakeDb.js";
import { call } from "./fakeDb.js";

const { config } = await import("../src/config/index.js");

// Google Vision is the only thing faked beyond fakeDb: `vision` is its next reply.
const realFetch = globalThis.fetch;
let vision;
globalThis.fetch = (url, init) =>
  String(url).startsWith("https://vision.googleapis.com/") ?
    Promise.resolve(vision())
  : realFetch(url, init);

const reads = (text) => () =>
  Response.json({
    responses: [{ textAnnotations: [{ description: text }] }],
  });
const INVOICE = reads("Invoice No: AB-77\nDate 05/11/2026\nTotal 1,250.50");
const NOTHING = reads("blurred page");
const FAILS = () =>
  Response.json({ error: { message: "quota" } }, { status: 429 });

beforeEach(() => {
  db.reset();
  config.googleVisionApiKey = "test-key";
});
afterAll(() => {
  globalThis.fetch = realFetch;
  config.googleVisionApiKey = "";
});

const OFFICE = 2;
const runOcr = () =>
  call("/v1/GatePass/ocr", { as: OFFICE, body: { GatePassId: 10 } });
const stored = () =>
  db.db
    .query(
      "SELECT InvoiceNo, InvoiceDate, VendorName, Amount, OcrStatus FROM TrnGatePass WHERE GatePassId = 10",
    )
    .get();
const SAVED = {
  InvoiceNo: "MANUAL-1",
  InvoiceDate: "2026-11-01",
  VendorName: "Sharma Traders",
  Amount: 99.5,
  OcrStatus: "manual",
};
const saveByHand = (row = SAVED) =>
  db.db.run(
    "UPDATE TrnGatePass SET InvoiceNo = ?, InvoiceDate = ?, VendorName = ?, Amount = ?, OcrStatus = ? WHERE GatePassId = 10",
    Object.values(row),
  );

describe("OCR never overwrites saved invoice details", () => {
  for (const [name, reply] of [
    ["an OCR service error", FAILS],
    ["a page with nothing to read", NOTHING],
    ["a successful read", INVOICE],
  ]) {
    test(`${name} keeps every saved value`, async () => {
      saveByHand();
      vision = reply;
      await runOcr();
      expect(stored()).toEqual(SAVED);
    });
  }

  test("the reply to a successful read carries the saved values", async () => {
    saveByHand();
    vision = INVOICE;
    expect((await runOcr()).obj).toMatchObject({
      invoiceNo: "MANUAL-1",
      vendorName: "Sharma Traders",
      amount: 99.5,
      ocrStatus: "manual",
    });
  });

  test("blank fields are filled and the typed vendor stays", async () => {
    saveByHand({
      InvoiceNo: null,
      InvoiceDate: null,
      VendorName: "Sharma Traders",
      Amount: null,
      OcrStatus: "manual",
    });
    vision = INVOICE;
    await runOcr();
    expect(stored()).toMatchObject({
      InvoiceNo: "AB-77",
      VendorName: "Sharma Traders",
      Amount: 1250.5,
      OcrStatus: "manual",
    });
    expect(stored().InvoiceDate).toStartWith("2026-11-05");
  });

  test("an untouched pass is filled as before", async () => {
    vision = INVOICE;
    const { obj } = await runOcr();
    expect(obj).toMatchObject({
      invoiceNo: "AB-77",
      amount: 1250.5,
      ocrStatus: "ok",
    });
    expect(stored()).toMatchObject({ InvoiceNo: "AB-77", OcrStatus: "ok" });
  });

  test("an untouched pass still records a failed read", async () => {
    vision = FAILS;
    expect((await runOcr()).message).toBe("quota");
    expect(stored()).toMatchObject({ InvoiceNo: null, OcrStatus: "failed" });
  });

  test("nothing to read is reported as failed", async () => {
    saveByHand();
    vision = NOTHING;
    expect((await runOcr()).obj.ocrStatus).toBe("failed");
  });
});
