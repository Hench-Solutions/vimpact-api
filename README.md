# Vimpact Care API (Node.js)

Node.js / Express port of `vimpactcareapi` (.NET 9, not part of this repo) with the same routes, response envelope, JWT claims, PIN/password hashing, SQL, and OCR behavior.

Frontends (`vimpactapp`, `guard-pwa`) point `VITE_API_URL` at this service.

## Requirements

- Node.js **22.22.1+**
- SQL Server (same database / schema as the .NET API)
- Optional: Google Cloud Vision API key (OCR)
- Photo storage: **AWS S3** (lazy; four `AWS_*` env vars required only for upload/serve photos — listing works with `DB_CONNECT` + `JWT_SECRET`)

## Quick start (local)

```bash
cd vimpact-api
cp .env.example .env
# Edit .env — set DB_CONNECT, JWT_SECRET, GOOGLE_VISION_API_KEY, etc.

bun install
bun run dev
```

API listens on `http://localhost:8000` by default (Swagger UI at `/`).

Frontends:

```bash
VITE_API_URL=http://localhost:8000
```

## Endpoint map (.NET → Node)

| Method         | Path                             | Auth       | Notes                                                                   |
| -------------- | -------------------------------- | ---------- | ----------------------------------------------------------------------- |
| `POST`         | `/Auth`                          | Anonymous  | Mode: `ValidateMobile` \| `SetPin` \| `VerifyPin`                       |
| `POST`         | `/User`                          | Admin¹     | Mode: `Add` \| `Update` \| `Login`                                      |
| `GET`          | `/User/list`                     | Admin      | Active users                                                            |
| `POST`         | `/GatePass`                      | Guard      | Multipart Mode: `Add` \| `Delete` \| `DeletePhoto`                      |
| `GET`          | `/GatePass/list`                 | Guard      | Guard's own history                                                     |
| `GET`          | `/GatePass/all`                  | Office     | Office view (all guards)                                                |
| `GET`          | `/GatePass/{id}/photos`          | Office/own | Photo URLs                                                              |
| `POST`         | `/GatePass/ocr`                  | Office     | Google Vision OCR (fills blank fields only)                             |
| `POST`         | `/GatePass/invoice`              | Office     | Manual invoice save                                                     |
| `POST`         | `/GatePass/purchases`            | Office     | Purchase vouchers matching an invoice number or party name              |
| `GET`          | `/gatepass/**`                   | Office     | Photos (streams from S3)                                                |
| `POST`         | `/Dump`                          | Uploads²   | `Initiate` \| `Complete` \| `Retry` \| `Cancel` \| `Delete`³            |
| `GET`          | `/Dump/types`, `/list`           | Uploads²   | File types; upload history                                              |
| `GET`          | `/Dump/{id}`                     | Uploads²   | One upload; also `/rows` and `/file`                                    |
| `GET`          | `/Dump/records`                  | Uploads²   | Search current records of one or all documents                          |
| `GET`          | `/Label/invoices`                | Labels     | Saved invoice lines between two dates, for printing                     |
| `POST`         | `/Label/upload`                  | Labels     | `Initiate` \| `Complete` \| `Cancel`; saves an invoice file             |
| `POST`         | `/Report/reconciliation`         | Reconc.    | Invoice reconciliation; needs a date range, party, status or text       |
| `GET`          | `/Report/parties`                | Reconc.    | Main parties to choose from, without their locations                    |
| `POST`         | `/Report/reconciliation/working` | Reconc.    | One invoice's sums, payment lines and bank credits behind its status    |
| `GET` / `POST` | `/Report/settings`               | Reconc.    | Days before a wait is IRN Pending or Payment Due; table `MstAppSetting` |
| `GET`          | `/`                              | —          | Swagger UI                                                              |
| `GET`          | `/health`                        | —          | Liveness                                                                |

² Any role with the Data Uploads page.

³ `Delete` is for Admin only. `Cancel` removes the caller's own upload while its file has not arrived.

¹ `Mode: Login` is public and returns a token plus the user's role and pages. "Admin" in the table means the Users page, which only Admin has. "Office" means any role with the All Entries page; "own" means a guard's own gate pass. All protected routes need `Authorization: Bearer <token>`. Role and pages are read from the database on each request: a missing or invalid token gives 401, missing access 403.

## Roles and pages

`MstRole`, `MstPage` and `MapRolePage` hold who can use what. An Admin edits roles under **User Management → Roles & Pages**; `/Role` and `/Me` serve that screen and the sidebar. Only the `SuperAdmin`, `Admin` and `Guard` rules, and which page each API route belongs to, are in code. Super Admin always has every page, and only a Super Admin can give the Super Admin role, change a Super Admin user, or change Admin's pages. Every other role, Admin included, has the pages given to it in Roles & Pages (Admin-only pages count for Admin alone). Anyone editing roles sees and hands out only pages they have themselves.

These tables and the `SuperAdmin` role already exist in the project database; the repo has no schema or setup scripts. Without them nobody can log in to the office app.

- `MstRole`: `RoleKey` (the value in `MstUser.Role`, up to 20 characters), `DisplayName`, `AppType` (`office` or `guard`), `IsSystem`
- `MstPage`: `PageKey`, `SectionTitle`, `Title`, `Path`, `Description`, `SortOrder`, `IsComingSoon`, `IsAdminOnly`
- `MapRolePage`: `RoleKey`, `PageKey`

A new screen needs a row in `MstPage` (added with SQL) and an entry in the office app's `src/lib/screens.jsx`.

Creating users needs an Admin token, so on an empty database the first Admin has to be inserted with SQL (`PasswordHash` is the uppercase hex SHA-256 of `username:password`).

The checks are only as strong as `JWT_SECRET`: use a long random value, never the one in `.env.example`.

Response envelope (camelCase):

```json
{
  "errorObj": [{ "errorCode": 0, "errorMessage": "Record found." }],
  "responseObj": {}
}
```

HTTP status mapping: `0→200`, `1→204`, `401→401`, `403→403`, `644→400`, other→`422`.

## Auth compatibility

- JWT: HS256, same issuer/audience/expiry env names as .NET `AppSettings`
- Claims use .NET `ClaimTypes.NameIdentifier` / `Name` URIs (tokens interchangeable if `JWT_SECRET` matches)
- PIN hash: `SHA256(`${mobile}:${pin}`)` → **uppercase** hex
- Password hash: `SHA256(`${username}:${password}`)` → uppercase hex

### Vercel JWT env (must match local / .NET)

Set these on the `vimpact-api` Vercel project (then **Redeploy**). Do **not** invent a new secret if Guard devices already have tokens — copy the value from local `.env` / .NET `JwtSecret`:

| Name                 | Required | Example / default                                                                                  |
| -------------------- | -------- | -------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`         | **Yes**  | Same string as local `.env` (currently the .NET Dev placeholder if that is what you deployed with) |
| `JWT_ISSUER`         | No       | `VimpactCareApi`                                                                                   |
| `JWT_AUDIENCE`       | No       | `VimpactCareApi.Client`                                                                            |
| `JWT_EXPIRY_MINUTES` | No       | `720` (12 hours)                                                                                   |

Paste `JWT_SECRET` **without** surrounding quotes on Vercel. Changing `JWT_SECRET` invalidates every existing Guard session — guards must log in again with PIN.

## Photo storage

Photos are stored in **AWS S3**. The API boots without AWS so `GET /GatePass/all` and auth work with only `DB_CONNECT` + `JWT_SECRET`. Set these when uploading or serving photo bytes:

```
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=ap-south-1
AWS_S3_BUCKET=your-bucket
```

DB stores relative paths like `/gatepass/{GatePassNo}/1.jpg` (unchanged Guard/office contract). Clients resolve them as `{API_BASE}/gatepass/...`. Uploads write S3 keys `gatepass/{No}/{file}`; `GET /gatepass/**` streams bytes from S3. The photos list API returning `"url": "/gatepass/..."` is expected — relative DB paths, not absolute S3 URLs.

## Data uploads

Bank statement, GRN, vendor payout, invoice (the BUSY sales voucher export Label Printing reads), sales return (BUSY's credit note list) and purchase voucher (BUSY's purchase list) files. The vendor payout report is read in both its older and newer column layouts. The browser sends the file straight to S3 (`dumps/{type}/{uuid}`) with a link from `Initiate`; `Complete` replies at once and the file is checked and saved in the background (`waitUntil` on Vercel). Rows show only when the whole upload is `completed`; work still `processing` after 3 minutes shows as failed with Retry. `Retry` does the work before it replies, so it does not depend on `waitUntil`. Columns and checks for each type are in `src/services/dumps/`. Files are limited to 20 MB (10 MB for the old `.xls` format) and 50,000 rows; anything over is refused whole. A file is also refused if any of it would be left out: data on a second sheet, a value in a column with no heading, a bank entry below the summary, an Excel error cell, an amount with more than 2 decimal places (3 for invoice quantity and price), or invoice lines that do not add up to the file's Total line. When an upload completes, older rows with the same key are marked `IsActive = 0` and `ReplacedBy` that upload (GRN: IRN ID; payout: invoice and check number; invoice and sales return: bill number, all its lines; purchase: supplier and bill number, all its lines; bank: date, reference, amounts and balance). Deleting the newer upload brings them back. The bucket's CORS rules must allow browser `PUT` with `Content-Type`.

`TrnDump`, `TrnDumpBankRow`, `TrnDumpGrnRow`, `TrnDumpPayoutRow`, `TrnDumpInvoiceRow`, `TrnDumpPurchaseRow` (with `IsActive`, `ReplacedBy` and key indexes named `IX_<table>_Key`, which the save and delete name) and the `data.uploads` row in `MstPage` already exist in the project database. A change to a type's columns needs the matching change to its table. Deploy the API before the office app.

Sales returns, the newer payout layout and the stored reconciliation need this, run once before the API that reads them is deployed (without it the reconciliation and every payout or sales return upload fail):

```sql
CREATE TABLE dbo.TrnDumpReturnRow (
  RowId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_TrnDumpReturnRow PRIMARY KEY NONCLUSTERED,
  DumpId int NOT NULL CONSTRAINT FK_TrnDumpReturnRow_Dump REFERENCES dbo.TrnDump (DumpId),
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL CONSTRAINT DF_TrnDumpReturnRow_IsActive DEFAULT (1),
  ReplacedBy int NULL CONSTRAINT FK_TrnDumpReturnRow_ReplacedBy REFERENCES dbo.TrnDump (DumpId),
  ReturnDate date NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  SaleBillNo nvarchar(200) NOT NULL,
  Particulars nvarchar(200) NULL,
  ItemDetails nvarchar(1000) NOT NULL,
  Quantity decimal(18,3) NULL,
  Unit nvarchar(200) NULL,
  Price decimal(18,3) NULL,
  Amount decimal(18,2) NULL
);
CREATE CLUSTERED INDEX IX_TrnDumpReturnRow_Dump ON dbo.TrnDumpReturnRow (DumpId, RowId);
CREATE INDEX IX_TrnDumpReturnRow_Key ON dbo.TrnDumpReturnRow (BillNo);
CREATE INDEX IX_TrnDumpReturnRow_ReplacedBy ON dbo.TrnDumpReturnRow (ReplacedBy);

ALTER TABLE dbo.TrnDumpPayoutRow ADD
  Category nvarchar(200) NULL,
  DueDate date NULL,
  PaymentBankName nvarchar(200) NULL,
  VendorSiteHoldFlag nvarchar(200) NULL,
  InvoiceHoldFlag nvarchar(200) NULL;

CREATE TABLE dbo.TrnReconReport (
  ReportId int NOT NULL CONSTRAINT PK_TrnReconReport PRIMARY KEY,
  FilesKey varchar(64) NOT NULL,
  DayKey varchar(40) NOT NULL,
  Report varchar(max) NOT NULL
);
```

Receipt Voucher uploads need this table first:

```sql
CREATE TABLE dbo.TrnDumpReceiptRow (
  RowId bigint IDENTITY(1,1) NOT NULL CONSTRAINT PK_TrnDumpReceiptRow PRIMARY KEY NONCLUSTERED,
  DumpId int NOT NULL CONSTRAINT FK_TrnDumpReceiptRow_Dump REFERENCES dbo.TrnDump (DumpId),
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL CONSTRAINT DF_TrnDumpReceiptRow_IsActive DEFAULT (1),
  ReplacedBy int NULL CONSTRAINT FK_TrnDumpReceiptRow_ReplacedBy REFERENCES dbo.TrnDump (DumpId),
  VoucherDate date NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  InvoiceNo nvarchar(200) NULL,
  Account nvarchar(200) NOT NULL,
  Debit decimal(18,2) NULL,
  Credit decimal(18,2) NULL,
  Narration nvarchar(1000) NULL,
  PaidInBank nvarchar(200) NULL,
  UtrNo nvarchar(200) NULL,
  Diff nvarchar(200) NULL
);
CREATE CLUSTERED INDEX IX_TrnDumpReceiptRow_Dump ON dbo.TrnDumpReceiptRow (DumpId, RowId);
CREATE INDEX IX_TrnDumpReceiptRow_Key ON dbo.TrnDumpReceiptRow (BillNo);
CREATE INDEX IX_TrnDumpReceiptRow_ReplacedBy ON dbo.TrnDumpReceiptRow (ReplacedBy);
```

The reconciliation keeps its rows in this table, one per invoice:

```sql
CREATE TABLE dbo.TrnReconInvoice (
  InvoiceDate date NULL,
  BillNo nvarchar(200) NOT NULL CONSTRAINT PK_TrnReconInvoice PRIMARY KEY,
  AmountWithGst decimal(18,2) NULL,
  Party nvarchar(max) NULL,
  IsFlipkart nvarchar(max) NULL,
  PoNumber nvarchar(max) NULL,
  DocketNo nvarchar(max) NULL,
  Transporter nvarchar(max) NULL,
  BusyAmount decimal(18,2) NULL,
  IrnId nvarchar(max) NULL,
  IrnStatus nvarchar(max) NULL,
  IrnDate date NULL,
  Warehouse nvarchar(max) NULL,
  InvoiceQty decimal(18,3) NULL,
  ReceivedQty decimal(18,3) NULL,
  RejectedQty decimal(18,3) NULL,
  RejectionReason nvarchar(max) NULL,
  IrnAmount decimal(18,2) NULL,
  ErpId nvarchar(max) NULL,
  FkInvoiceAmount decimal(18,2) NULL,
  ReportTds decimal(18,2) NULL,
  DebitNoteCount decimal(18,3) NULL,
  DebitNoteAmount decimal(18,2) NULL,
  Settled decimal(18,2) NULL,
  ReportCharges decimal(18,2) NULL,
  Utrs nvarchar(max) NULL,
  LastPaymentDate date NULL,
  BankAmount decimal(18,2) NULL,
  BankDates nvarchar(max) NULL,
  BankRefs nvarchar(max) NULL,
  ReturnNos nvarchar(max) NULL,
  ReturnDates nvarchar(max) NULL,
  ReturnQty decimal(18,3) NULL,
  ReturnAmount decimal(18,2) NULL,
  ReturnType nvarchar(max) NULL,
  Status nvarchar(max) NULL,
  ReturnWithGst decimal(18,2) NULL,
  NetInvoice decimal(18,2) NULL,
  HairCut decimal(18,2) NULL,
  Charges decimal(18,2) NULL,
  Tds decimal(18,2) NULL,
  SetOff decimal(18,2) NULL,
  NetPayable decimal(18,2) NULL,
  Paid decimal(18,2) NULL,
  Outstanding decimal(18,2) NULL,
  ToReceive decimal(18,2) NULL,
  PaidNoUtr decimal(18,2) NULL,
  Financing decimal(18,2) NULL,
  Checks nvarchar(max) NULL,
  [Print] nvarchar(max) NULL,
  UpdatedAt datetime2(0) NOT NULL CONSTRAINT DF_TrnReconInvoice_UpdatedAt DEFAULT (GETDATE())
);
```

### Invoice reconciliation

Built from the current rows of the five documents (read from the clean tables above) to the client's own Reconciliation sheet. Invoice amount is BUSY's `Amount` + 18% GST. What Flipkart holds back is the Hair Cut (partly paid); payments with no UTR are matched to the bank by day, and the gap (under 1%) is the payment partner's financing charge. The rows are kept in `TrnReconInvoice`; `TrnReconReport` records which files, day and code they came from. Nothing changed: the rows are served from the table (read and written compressed, so it is quick from a distance) and no file is read. Another day or day limit: rows with money received stay as they are, and only unpaid invoices are read and worked out (the bank statement is not read). A file added or deleted: all files are read, since a late return or correction can change a settled invoice; a fully paid one stays as stored while the fingerprint of its own data is the same. A deploy works everything out once. An upload prepares it in the background. Rows changed by hand in the database are not noticed: delete the `TrnReconReport` row afterwards. `TrnInvoiceRecon` is no longer used.

### Clean tables for the reconciliation

The dump tables keep every column of each file. The reconciliation reads only the `TrnNorm*` tables: the fields it uses, under names that are not Flipkart's, with `Source` (the upload type) and, on receipts and payments, `Party`. Each save or delete of an upload fills that type's rows again in the same transaction (`src/services/reconciliation/normalise.js`). A party whose files have other columns gets its own dump table and a mapping there; its matching rules still have to be written.

Create the tables, then fill them from the current dump rows, **before** the API that reads them is deployed:

```sql
CREATE TABLE dbo.TrnNormInvoice (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  InvoiceDate date NULL,
  Party nvarchar(200) NULL,
  PoNumber nvarchar(200) NULL,
  DocketNo nvarchar(200) NULL,
  Transporter nvarchar(200) NULL,
  Quantity decimal(18,3) NULL,
  Amount decimal(18,2) NULL,
  CONSTRAINT PK_TrnNormInvoice PRIMARY KEY (Source, BillNo)
);
CREATE TABLE dbo.TrnNormGoodsReceipt (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  RowId bigint NOT NULL,
  Party nvarchar(200) NOT NULL,
  ReceiptNo nvarchar(200) NOT NULL,
  ReceiptStatus nvarchar(200) NULL,
  VendorBillNo nvarchar(200) NULL,
  PartyInvoiceId nvarchar(200) NULL,
  ReceiptDate date NULL,
  InvoiceQuantity int NULL,
  ReceivedQuantity int NULL,
  RejectedQuantity int NULL,
  RejectionReason nvarchar(1000) NULL,
  InvoiceAmount decimal(18,2) NULL,
  Warehouse nvarchar(200) NULL,
  CONSTRAINT PK_TrnNormGoodsReceipt PRIMARY KEY (Source, RowId)
);
CREATE TABLE dbo.TrnNormPayment (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  RowId bigint NOT NULL,
  Party nvarchar(200) NOT NULL,
  InvoiceRef nvarchar(200) NOT NULL,
  InvoiceType nvarchar(200) NULL,
  InvoiceAmount decimal(18,2) NULL,
  PartyInvoiceId nvarchar(200) NULL,
  TdsAmount decimal(18,2) NULL,
  PaymentAmount decimal(18,2) NULL,
  PaymentDate date NULL,
  UtrNumber nvarchar(200) NULL,
  Charges decimal(18,2) NULL,
  PaymentRef nvarchar(200) NOT NULL,
  CONSTRAINT PK_TrnNormPayment PRIMARY KEY (Source, RowId)
);
CREATE TABLE dbo.TrnNormBankCredit (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  RowId bigint NOT NULL,
  TxnDate date NOT NULL,
  RefNo nvarchar(200) NULL,
  Deposit decimal(18,2) NOT NULL,
  CONSTRAINT PK_TrnNormBankCredit PRIMARY KEY (Source, RowId)
);
CREATE TABLE dbo.TrnNormReturn (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  RowId bigint NOT NULL,
  ReturnNo nvarchar(200) NOT NULL,
  SaleBillNo nvarchar(200) NOT NULL,
  ReturnDate date NOT NULL,
  Quantity decimal(18,3) NULL,
  Amount decimal(18,2) NULL,
  CONSTRAINT PK_TrnNormReturn PRIMARY KEY (Source, RowId)
);
```

Filling is safe to repeat; run it again if a file was uploaded or deleted between filling and the deploy, then delete the `TrnReconReport` row:

```bash
bun -e 'const {execute}=await import("./src/db/index.js");const n=await import("./src/services/reconciliation/normalise.js");for(const type of Object.keys(n.NORMALISED))await execute(`SET XACT_ABORT ON; BEGIN TRAN; ${n.TAKE_TURNS} ${n.refreshSql(type)} COMMIT`);process.exit(0)'
```

### Gate pass invoice check

Saving a gate pass's invoice looks for its invoice number and vendor in the live Purchase Voucher rows (bill number ignoring case and punctuation; supplier name ignoring brackets and Ltd/Pvt, one name inside the other as whole words). Found: `TrnGatePass.InvoiceVerified = 1`, shown as Verified; not found: Pending review; no invoice number: Awaiting invoice. Every pass with an invoice is checked again when a purchase upload completes or is deleted. Needs `ALTER TABLE dbo.TrnGatePass ADD InvoiceVerified bit NOT NULL DEFAULT 0` before the API is deployed.

### One-time sync (existing wwwroot → S3)

Upload local `wwwroot/gatepass` so object keys match DB paths:

```bash
# From the folder that contains the gatepass/ directory (e.g. wwwroot):
aws s3 sync ./gatepass "s3://$AWS_S3_BUCKET/gatepass" --region "$AWS_REGION"
```

Resulting keys: `gatepass/{GatePassNo}/1.jpg`, etc. No DB changes needed.

## Deploy (example: Vercel)

1. Set Root Directory to `vimpact-api`.
2. Set the four `AWS_*` vars for photo upload/serve (optional for list-only). No `PHOTO_STORAGE_PROVIDER` needed.
3. Keep "Automatically expose System Environment Variables" on (Settings → Environment Variables). Without `VERCEL_GIT_COMMIT_SHA` every new server start works the whole reconciliation out again.
4. Allow SQL Server connections from the host’s egress IPs.
5. Point `VITE_API_URL` at the deployed API URL.
6. One-time: sync existing photos to S3 (above).

## Scripts

| Command             | Description             |
| ------------------- | ----------------------- |
| `bun run dev`       | Watch mode local server |
| `bun test`          | Access-control tests    |
| `bun start`         | Production local server |
| `bun run lint`      | ESLint                  |
| `bun run lint:fix`  | ESLint with autofix     |
| `bun run fmt`       | Format with Prettier    |
| `bun run fmt:check` | Check formatting        |
| `bun run validate`  | Lint and format check   |

A Husky pre-commit hook runs lint-staged, then the ggshield secret scan if ggshield is installed.

## Project layout

```
vimpact-api/
  api/index.js              Serverless-style entry
  src/
    app.js                  Express app
    server.js               Local listener
    config/                 Env + OpenAPI
    middleware/             Auth + errors
    routes/                 Auth, User, GatePass
    services/               Business + OCR + storage (S3)
    db/                     mssql pool
    utils/                  constants, crypto, envelope
  vercel.json               Optional deploy config
  .env.example
```
