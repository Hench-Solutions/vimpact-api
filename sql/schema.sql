-- Every Vimpact table, for an empty database. Generated from the live catalog; no user data.
-- The database also holds other applications' tables: run this only where these do not exist.

CREATE TABLE dbo.MstUser (
  UserId int IDENTITY(1,1) NOT NULL,
  [Name] nvarchar(100) NOT NULL,
  Mobile varchar(10) NOT NULL,
  [Role] varchar(30) NOT NULL,
  GateName nvarchar(50) NULL,
  PinHash varchar(64) NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  CreatedAt datetime NOT NULL DEFAULT (getdate()),
  Designation nvarchar(50) NULL,
  Email nvarchar(100) NULL,
  Username varchar(50) NULL,
  PasswordHash varchar(64) NULL,
  FailedLogins int NOT NULL DEFAULT 0,
  LockedUntil datetime NULL,
  CONSTRAINT PK__MstUser__1788CC4C3C510028 PRIMARY KEY CLUSTERED (UserId),
  CONSTRAINT UQ__MstUser__6FAE0782C63BC771 UNIQUE NONCLUSTERED (Mobile)
);

CREATE UNIQUE NONCLUSTERED INDEX UX_MstUser_Username ON dbo.MstUser (Username) WHERE ([Username] IS NOT NULL);

CREATE TABLE dbo.MstRole (
  RoleKey varchar(20) NOT NULL,
  DisplayName nvarchar(50) NOT NULL,
  AppType varchar(10) NOT NULL,
  IsSystem bit NOT NULL DEFAULT ((0)),
  CONSTRAINT PK_MstRole PRIMARY KEY CLUSTERED (RoleKey),
  CONSTRAINT CK_MstRole_AppType CHECK ([AppType]='guard' OR [AppType]='office')
);

CREATE TABLE dbo.MstPage (
  PageKey varchar(40) NOT NULL,
  SectionTitle nvarchar(50) NOT NULL,
  [Title] nvarchar(50) NOT NULL,
  [Path] varchar(100) NOT NULL,
  [Description] nvarchar(200) NULL,
  SortOrder int NOT NULL,
  IsComingSoon bit NOT NULL,
  IsAdminOnly bit NOT NULL,
  CONSTRAINT PK_MstPage PRIMARY KEY CLUSTERED (PageKey)
);

CREATE TABLE dbo.MapRolePage (
  RoleKey varchar(20) NOT NULL,
  PageKey varchar(40) NOT NULL,
  CONSTRAINT PK_MapRolePage PRIMARY KEY CLUSTERED (RoleKey, PageKey)
);

CREATE TABLE dbo.MstAppSetting (
  SettingKey nvarchar(50) NOT NULL,
  SettingValue nvarchar(100) NOT NULL,
  UpdatedBy int NULL,
  UpdatedAt datetime NOT NULL DEFAULT (getdate()),
  CONSTRAINT PK_MstAppSetting PRIMARY KEY CLUSTERED (SettingKey)
);

CREATE TABLE dbo.TrnGatePass (
  GatePassId int IDENTITY(1,1) NOT NULL,
  GatePassNo varchar(20) NOT NULL,
  GuardId int NOT NULL,
  [Status] varchar(20) NOT NULL DEFAULT ('queued'),
  CreatedAt datetime NOT NULL DEFAULT (getdate()),
  EditUsed bit NOT NULL DEFAULT ((0)),
  IsActive bit NOT NULL DEFAULT ((1)),
  InvoiceNo nvarchar(50) NULL,
  InvoiceDate date NULL,
  VendorName nvarchar(150) NULL,
  Amount decimal(18,2) NULL,
  OcrStatus varchar(20) NOT NULL DEFAULT ('pending'),
  OcrRawText nvarchar(max) NULL,
  InvoiceVerified bit NOT NULL DEFAULT ((0)),
  DeleteReason nvarchar(300) NULL,
  DeletedBy int NULL,
  DeletedAt datetime NULL,
  CONSTRAINT PK__TrnGateP__53AA30AC842CDB92 PRIMARY KEY CLUSTERED (GatePassId),
  CONSTRAINT UQ__TrnGateP__53AA1916D6143B49 UNIQUE NONCLUSTERED (GatePassNo)
);

CREATE NONCLUSTERED INDEX IX_TrnGatePass_GuardId ON dbo.TrnGatePass (GuardId);

CREATE TABLE dbo.TrnGatePassPhoto (
  PhotoId int IDENTITY(1,1) NOT NULL,
  GatePassId int NOT NULL,
  FilePath varchar(300) NOT NULL,
  TakenAt datetime NOT NULL DEFAULT (getdate()),
  IsActive bit NOT NULL DEFAULT ((1)),
  CONSTRAINT PK__TrnGateP__21B7B5E2CE06F359 PRIMARY KEY CLUSTERED (PhotoId)
);

CREATE NONCLUSTERED INDEX IX_TrnGatePassPhoto_GatePassId ON dbo.TrnGatePassPhoto (GatePassId);

CREATE TABLE dbo.TrnGatePassCounter (
  CounterDate date NOT NULL,
  LastNo int NOT NULL DEFAULT ((0)),
  CONSTRAINT PK__TrnGateP__622836D7C76D4A6A PRIMARY KEY CLUSTERED (CounterDate)
);

CREATE TABLE dbo.TrnDump (
  DumpId int IDENTITY(1,1) NOT NULL,
  TypeKey varchar(20) NOT NULL,
  FileName nvarchar(260) NOT NULL,
  FilePath varchar(300) NOT NULL,
  FileSize int NULL,
  FileHash char(64) NULL,
  [Status] varchar(20) NOT NULL,
  Attempt int NOT NULL DEFAULT ((0)),
  ProcessingStartedAt datetime NULL,
  ErrorMessage nvarchar(2000) NULL,
  RowTotal int NULL,
  PeriodFrom date NULL,
  PeriodTo date NULL,
  AccountLast4 varchar(4) NULL,
  OpeningBalance decimal(18,2) NULL,
  ClosingBalance decimal(18,2) NULL,
  UploadedBy int NOT NULL,
  UploadedAt datetime NOT NULL DEFAULT (getdate()),
  CompletedAt datetime NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  DeletedBy int NULL,
  DeletedAt datetime NULL,
  CONSTRAINT PK_TrnDump PRIMARY KEY CLUSTERED (DumpId)
);

CREATE UNIQUE NONCLUSTERED INDEX UX_TrnDump_File ON dbo.TrnDump (TypeKey, FileHash) WHERE ([FileHash] IS NOT NULL AND [IsActive]=(1));

CREATE NONCLUSTERED INDEX IX_TrnDump_Uploaded ON dbo.TrnDump (IsActive, UploadedAt);

CREATE TABLE dbo.TrnDumpBankRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  TxnDate date NOT NULL,
  Narration nvarchar(1000) NULL,
  RefNo nvarchar(200) NULL,
  ValueDate date NOT NULL,
  Withdrawal decimal(18,2) NULL,
  Deposit decimal(18,2) NULL,
  ClosingBalance decimal(18,2) NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  CONSTRAINT PK_TrnDumpBankRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpBankRow_Dump ON dbo.TrnDumpBankRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpBankRow_Key ON dbo.TrnDumpBankRow (TxnDate, RefNo, Withdrawal, Deposit, ClosingBalance);

CREATE NONCLUSTERED INDEX IX_TrnDumpBankRow_ReplacedBy ON dbo.TrnDumpBankRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpGrnRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  SuperCategory nvarchar(200) NULL,
  Category nvarchar(200) NULL,
  Vertical nvarchar(200) NULL,
  ReceiveCompletedRemark nvarchar(1000) NULL,
  InvoiceQuantityDifference int NULL,
  TenantId nvarchar(200) NULL,
  TenantName nvarchar(200) NULL,
  VendorSiteName nvarchar(200) NULL,
  VendorSiteOuid nvarchar(200) NULL,
  WarehouseName nvarchar(200) NULL,
  WarehouseOuid nvarchar(200) NULL,
  OrderId nvarchar(200) NULL,
  ConsignmentId nvarchar(200) NULL,
  IrnId nvarchar(200) NOT NULL,
  IrnStatus nvarchar(200) NULL,
  InventoryType nvarchar(200) NULL,
  Marketplace nvarchar(200) NULL,
  MovementType nvarchar(200) NULL,
  DocId nvarchar(200) NULL,
  IrnCreatedAt datetime2(0) NULL,
  ReceivedQuantity int NULL,
  RejectedQuantity int NULL,
  RejectionReason nvarchar(1000) NULL,
  QcUnresolvedQuantity int NULL,
  VendorInvoiceId nvarchar(200) NULL,
  InvoiceId nvarchar(200) NULL,
  VendorInvoiceDate datetime2(0) NULL,
  InvoiceAcceptedDate datetime2(0) NULL,
  HandoverType nvarchar(200) NULL,
  InvoiceQuantity int NULL,
  InvoiceAmount decimal(18,2) NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  CONSTRAINT PK_TrnDumpGrnRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpGrnRow_Dump ON dbo.TrnDumpGrnRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpGrnRow_Key ON dbo.TrnDumpGrnRow (IrnId);

CREATE NONCLUSTERED INDEX IX_TrnDumpGrnRow_ReplacedBy ON dbo.TrnDumpGrnRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpInvoiceRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  InvoiceDate date NOT NULL,
  PoNumber nvarchar(200) NULL,
  DocketNo nvarchar(200) NULL,
  Transporter nvarchar(200) NULL,
  BillNo nvarchar(200) NOT NULL,
  Particulars nvarchar(200) NULL,
  SkuCode nvarchar(200) NULL,
  ItemDetails nvarchar(1000) NOT NULL,
  Boxes int NULL,
  Quantity decimal(18,3) NULL,
  Unit nvarchar(200) NULL,
  Price decimal(18,3) NULL,
  Amount decimal(18,2) NULL,
  AmountWithGst decimal(18,2) NULL,
  CONSTRAINT PK_TrnDumpInvoiceRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpInvoiceRow_Dump ON dbo.TrnDumpInvoiceRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpInvoiceRow_Key ON dbo.TrnDumpInvoiceRow (BillNo);

CREATE NONCLUSTERED INDEX IX_TrnDumpInvoiceRow_ReplacedBy ON dbo.TrnDumpInvoiceRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpPayoutRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  LegalEntityName nvarchar(200) NULL,
  BusinessUnit nvarchar(200) NULL,
  VendorId nvarchar(200) NULL,
  SupplierNumber nvarchar(200) NULL,
  SupplierName nvarchar(200) NULL,
  SupplierSite nvarchar(200) NULL,
  BankName nvarchar(200) NULL,
  IfscCode nvarchar(200) NULL,
  BankAccountNumber nvarchar(200) NULL,
  PoNumber nvarchar(200) NULL,
  InvoiceNumber nvarchar(200) NOT NULL,
  OriginalInvoiceNumber nvarchar(200) NULL,
  InvoiceType nvarchar(200) NULL,
  InvoiceDate date NULL,
  InvoiceApprovalStatus nvarchar(200) NULL,
  InvoiceAmount decimal(18,2) NULL,
  ErpId nvarchar(200) NULL,
  Currency nvarchar(200) NULL,
  TdsAmount decimal(18,2) NULL,
  UnpaidAmount decimal(18,2) NULL,
  PayGroup nvarchar(200) NULL,
  CheckNumber nvarchar(200) NOT NULL,
  CheckStatus nvarchar(200) NULL,
  PaymentDate date NULL,
  PaymentAmount decimal(18,2) NOT NULL,
  PaymentDescription nvarchar(1000) NULL,
  CheckClearedDate date NULL,
  ZeroPaymentNumber nvarchar(200) NULL,
  UtrNumber nvarchar(200) NULL,
  BankCharges decimal(18,2) NULL,
  BankClearanceDate date NULL,
  BankRejectedReason nvarchar(1000) NULL,
  ScfNonScf nvarchar(200) NULL,
  VendorDiscountAmount decimal(18,2) NULL,
  VendorNetPayable decimal(18,2) NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  Category nvarchar(200) NULL,
  DueDate date NULL,
  PaymentBankName nvarchar(200) NULL,
  VendorSiteHoldFlag nvarchar(200) NULL,
  InvoiceHoldFlag nvarchar(200) NULL,
  CONSTRAINT PK_TrnDumpPayoutRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpPayoutRow_Dump ON dbo.TrnDumpPayoutRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpPayoutRow_Key ON dbo.TrnDumpPayoutRow (InvoiceNumber, CheckNumber);

CREATE NONCLUSTERED INDEX IX_TrnDumpPayoutRow_ReplacedBy ON dbo.TrnDumpPayoutRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpPurchaseRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  VoucherDate date NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  Particulars nvarchar(200) NOT NULL,
  ItemGroup nvarchar(200) NULL,
  ItemDetails nvarchar(1000) NOT NULL,
  Quantity decimal(18,3) NULL,
  Unit nvarchar(200) NULL,
  Price decimal(18,3) NULL,
  Amount decimal(18,2) NULL,
  GstAmount decimal(18,2) NULL,
  CONSTRAINT PK_TrnDumpPurchaseRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpPurchaseRow_Dump ON dbo.TrnDumpPurchaseRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpPurchaseRow_Key ON dbo.TrnDumpPurchaseRow (Particulars, BillNo);

CREATE NONCLUSTERED INDEX IX_TrnDumpPurchaseRow_ReplacedBy ON dbo.TrnDumpPurchaseRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpReceiptRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  VoucherDate date NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  InvoiceNo nvarchar(200) NULL,
  Account nvarchar(200) NOT NULL,
  Debit decimal(18,2) NULL,
  Credit decimal(18,2) NULL,
  Narration nvarchar(1000) NULL,
  PaidInBank nvarchar(200) NULL,
  UtrNo nvarchar(200) NULL,
  Diff nvarchar(200) NULL,
  CONSTRAINT PK_TrnDumpReceiptRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpReceiptRow_Dump ON dbo.TrnDumpReceiptRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpReceiptRow_Key ON dbo.TrnDumpReceiptRow (BillNo);

CREATE NONCLUSTERED INDEX IX_TrnDumpReceiptRow_ReplacedBy ON dbo.TrnDumpReceiptRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpReturnRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  ReturnDate date NOT NULL,
  BillNo nvarchar(200) NOT NULL,
  SaleBillNo nvarchar(200) NOT NULL,
  Particulars nvarchar(200) NULL,
  ItemDetails nvarchar(1000) NOT NULL,
  Quantity decimal(18,3) NULL,
  Unit nvarchar(200) NULL,
  Price decimal(18,3) NULL,
  Amount decimal(18,2) NULL,
  CONSTRAINT PK_TrnDumpReturnRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpReturnRow_Dump ON dbo.TrnDumpReturnRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpReturnRow_Key ON dbo.TrnDumpReturnRow (BillNo);

CREATE NONCLUSTERED INDEX IX_TrnDumpReturnRow_ReplacedBy ON dbo.TrnDumpReturnRow (ReplacedBy);

CREATE TABLE dbo.TrnDumpStockRow (
  RowId bigint IDENTITY(1,1) NOT NULL,
  DumpId int NOT NULL,
  ExcelRow int NOT NULL,
  ItemName nvarchar(200) NOT NULL,
  GroupName nvarchar(100) NOT NULL,
  UnitCode nvarchar(20) NOT NULL,
  SkuCode nvarchar(50) NULL,
  Quantity decimal(18,3) NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  ReplacedBy int NULL,
  CONSTRAINT PK_TrnDumpStockRow PRIMARY KEY NONCLUSTERED (RowId)
);

CREATE CLUSTERED INDEX IX_TrnDumpStockRow_Dump ON dbo.TrnDumpStockRow (DumpId, RowId);

CREATE NONCLUSTERED INDEX IX_TrnDumpStockRow_Key ON dbo.TrnDumpStockRow (ItemName);

CREATE NONCLUSTERED INDEX IX_TrnDumpStockRow_ReplacedBy ON dbo.TrnDumpStockRow (ReplacedBy);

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
  CONSTRAINT PK_TrnNormInvoice PRIMARY KEY CLUSTERED (Source, BillNo)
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
  CONSTRAINT PK_TrnNormGoodsReceipt PRIMARY KEY CLUSTERED (Source, RowId)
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
  CONSTRAINT PK_TrnNormPayment PRIMARY KEY CLUSTERED (Source, RowId)
);

CREATE TABLE dbo.TrnNormBankCredit (
  Source varchar(20) NOT NULL,
  DumpId int NOT NULL,
  RowId bigint NOT NULL,
  TxnDate date NOT NULL,
  RefNo nvarchar(200) NULL,
  Deposit decimal(18,2) NOT NULL,
  CONSTRAINT PK_TrnNormBankCredit PRIMARY KEY CLUSTERED (Source, RowId)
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
  CONSTRAINT PK_TrnNormReturn PRIMARY KEY CLUSTERED (Source, RowId)
);

CREATE TABLE dbo.TrnReconInvoice (
  InvoiceDate date NULL,
  BillNo nvarchar(200) NOT NULL,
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
  [Status] nvarchar(max) NULL,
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
  UpdatedAt datetime2(0) NOT NULL DEFAULT (getdate()),
  CONSTRAINT PK_TrnReconInvoice PRIMARY KEY CLUSTERED (BillNo)
);

CREATE TABLE dbo.TrnReconReport (
  ReportId int NOT NULL,
  FilesKey varchar(64) NOT NULL,
  DayKey varchar(40) NOT NULL,
  Report varchar(max) NOT NULL,
  CONSTRAINT PK_TrnReconReport PRIMARY KEY CLUSTERED (ReportId)
);

CREATE TABLE dbo.MstStockUnit (
  UnitId int IDENTITY(1,1) NOT NULL,
  UnitCode nvarchar(20) NOT NULL,
  UnitName nvarchar(50) NOT NULL,
  AllowsDecimals bit NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  CONSTRAINT PK_MstStockUnit PRIMARY KEY CLUSTERED (UnitId),
  CONSTRAINT UQ_MstStockUnit_Code UNIQUE NONCLUSTERED (UnitCode)
);

CREATE TABLE dbo.MstStockGroup (
  GroupId int IDENTITY(1,1) NOT NULL,
  GroupName nvarchar(100) NOT NULL,
  ShowInStockEntry bit NOT NULL DEFAULT ((1)),
  IsActive bit NOT NULL DEFAULT ((1)),
  CONSTRAINT PK_MstStockGroup PRIMARY KEY CLUSTERED (GroupId),
  CONSTRAINT UQ_MstStockGroup_Name UNIQUE NONCLUSTERED (GroupName)
);

CREATE TABLE dbo.MstStockItem (
  ItemId int IDENTITY(1,1) NOT NULL,
  GroupId int NOT NULL,
  ItemName nvarchar(200) NOT NULL,
  SkuCode nvarchar(50) NULL,
  UnitId int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  CONSTRAINT PK_MstStockItem PRIMARY KEY CLUSTERED (ItemId),
  CONSTRAINT UQ_MstStockItem_Name UNIQUE NONCLUSTERED (ItemName)
);

CREATE TABLE dbo.TrnStockCount (
  CountId int IDENTITY(1,1) NOT NULL,
  CountNo varchar(20) NOT NULL,
  CountDate date NOT NULL,
  SubmittedBy int NOT NULL,
  SubmittedAt datetime NOT NULL DEFAULT (getdate()),
  ItemCount int NOT NULL,
  IsActive bit NOT NULL DEFAULT ((1)),
  VoidReason nvarchar(300) NULL,
  VoidedBy int NULL,
  VoidedAt datetime NULL,
  IsPublished bit NOT NULL DEFAULT ((1)),
  PublishedBy int NULL,
  PublishedAt datetime NULL,
  CONSTRAINT PK_TrnStockCount PRIMARY KEY CLUSTERED (CountId),
  CONSTRAINT UQ_TrnStockCount_No UNIQUE NONCLUSTERED (CountNo)
);

CREATE NONCLUSTERED INDEX IX_TrnStockCount_CountDate ON dbo.TrnStockCount (CountDate);

CREATE TABLE dbo.TrnStockCountLine (
  LineId int IDENTITY(1,1) NOT NULL,
  CountId int NOT NULL,
  ItemId int NOT NULL,
  ItemName nvarchar(200) NOT NULL,
  GroupName nvarchar(100) NOT NULL,
  UnitCode nvarchar(20) NOT NULL,
  Quantity decimal(18,3) NOT NULL,
  CONSTRAINT PK_TrnStockCountLine PRIMARY KEY CLUSTERED (LineId)
);

CREATE NONCLUSTERED INDEX IX_TrnStockCountLine_CountId ON dbo.TrnStockCountLine (CountId);

CREATE TABLE dbo.TrnStockCountCounter (
  CountYear int NOT NULL,
  LastNo int NOT NULL,
  CONSTRAINT PK_TrnStockCountCounter PRIMARY KEY CLUSTERED (CountYear)
);

ALTER TABLE dbo.MapRolePage ADD CONSTRAINT FK_MapRolePage_Page FOREIGN KEY (PageKey) REFERENCES dbo.MstPage (PageKey);

ALTER TABLE dbo.MapRolePage ADD CONSTRAINT FK_MapRolePage_Role FOREIGN KEY (RoleKey) REFERENCES dbo.MstRole (RoleKey);

ALTER TABLE dbo.TrnDump ADD CONSTRAINT FK_TrnDump_DeletedBy FOREIGN KEY (DeletedBy) REFERENCES dbo.MstUser (UserId);

ALTER TABLE dbo.TrnDump ADD CONSTRAINT FK_TrnDump_UploadedBy FOREIGN KEY (UploadedBy) REFERENCES dbo.MstUser (UserId);

ALTER TABLE dbo.TrnDumpBankRow ADD CONSTRAINT FK_TrnDumpBankRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpBankRow ADD CONSTRAINT FK_TrnDumpBankRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpGrnRow ADD CONSTRAINT FK_TrnDumpGrnRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpGrnRow ADD CONSTRAINT FK_TrnDumpGrnRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpInvoiceRow ADD CONSTRAINT FK_TrnDumpInvoiceRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpInvoiceRow ADD CONSTRAINT FK_TrnDumpInvoiceRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpPayoutRow ADD CONSTRAINT FK_TrnDumpPayoutRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpPayoutRow ADD CONSTRAINT FK_TrnDumpPayoutRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpPurchaseRow ADD CONSTRAINT FK_TrnDumpPurchaseRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpPurchaseRow ADD CONSTRAINT FK_TrnDumpPurchaseRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpReceiptRow ADD CONSTRAINT FK_TrnDumpReceiptRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpReceiptRow ADD CONSTRAINT FK_TrnDumpReceiptRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpReturnRow ADD CONSTRAINT FK_TrnDumpReturnRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpReturnRow ADD CONSTRAINT FK_TrnDumpReturnRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpStockRow ADD CONSTRAINT FK_TrnDumpStockRow_Dump FOREIGN KEY (DumpId) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnDumpStockRow ADD CONSTRAINT FK_TrnDumpStockRow_ReplacedBy FOREIGN KEY (ReplacedBy) REFERENCES dbo.TrnDump (DumpId);

ALTER TABLE dbo.TrnGatePass ADD CONSTRAINT FK__TrnGatePa__Guard__75035A77 FOREIGN KEY (GuardId) REFERENCES dbo.MstUser (UserId);

ALTER TABLE dbo.TrnGatePass ADD CONSTRAINT FK_TrnGatePass_DeletedBy FOREIGN KEY (DeletedBy) REFERENCES dbo.MstUser (UserId);
ALTER TABLE dbo.TrnGatePassPhoto ADD CONSTRAINT FK__TrnGatePa__GateP__7BB05806 FOREIGN KEY (GatePassId) REFERENCES dbo.TrnGatePass (GatePassId);

ALTER TABLE dbo.MstStockItem ADD CONSTRAINT FK_MstStockItem_Group FOREIGN KEY (GroupId) REFERENCES dbo.MstStockGroup (GroupId);
ALTER TABLE dbo.MstStockItem ADD CONSTRAINT FK_MstStockItem_Unit FOREIGN KEY (UnitId) REFERENCES dbo.MstStockUnit (UnitId);
ALTER TABLE dbo.TrnStockCount ADD CONSTRAINT FK_TrnStockCount_SubmittedBy FOREIGN KEY (SubmittedBy) REFERENCES dbo.MstUser (UserId);
ALTER TABLE dbo.TrnStockCount ADD CONSTRAINT FK_TrnStockCount_PublishedBy FOREIGN KEY (PublishedBy) REFERENCES dbo.MstUser (UserId);
ALTER TABLE dbo.TrnStockCount ADD CONSTRAINT FK_TrnStockCount_VoidedBy FOREIGN KEY (VoidedBy) REFERENCES dbo.MstUser (UserId);
ALTER TABLE dbo.TrnStockCountLine ADD CONSTRAINT FK_TrnStockCountLine_Count FOREIGN KEY (CountId) REFERENCES dbo.TrnStockCount (CountId);
ALTER TABLE dbo.TrnStockCountLine ADD CONSTRAINT FK_TrnStockCountLine_Item FOREIGN KEY (ItemId) REFERENCES dbo.MstStockItem (ItemId);

-- The roles, the pages and which role opens which page.

INSERT INTO dbo.MstRole (RoleKey, DisplayName, AppType, IsSystem) VALUES
  (N'Admin', N'Admin', N'office', 1),
  (N'DataEntryOperatorInw', N'Data Entry Operator - Inward', N'office', 0),
  (N'Despatch', N'Dispatch', N'office', 0),
  (N'Finance', N'Finance', N'office', 0),
  (N'Guard', N'Guard', N'guard', 1),
  (N'OfficeStaff', N'Coordinator', N'office', 0),
  (N'SuperAdmin', N'Super Admin', N'office', 1);

INSERT INTO dbo.MstPage (PageKey, SectionTitle, [Title], [Path], [Description], SortOrder, IsComingSoon, IsAdminOnly) VALUES
  (N'dashboard', N'Dashboard', N'Dashboard', N'/dashboard', NULL, 10, 0, 0),
  (N'data.uploads', N'Data Uploads', N'Data Uploads', N'/data-uploads', N'Upload bank, Flipkart, invoice, voucher and stock files', 65, 0, 0),
  (N'dispatch.labels', N'Dispatch', N'Label Printing', N'/dispatch/labels', N'Print box labels from Excel', 60, 0, 0),
  (N'stock.entry', N'Stock', N'Stock Entry', N'/stock/entry', N'Add stock, review it and publish', 62, 0, 0),
  (N'stock.view', N'Stock', N'Stock View', N'/stock/view', N'View published stock', 63, 0, 0),
  (N'stock.masters', N'Stock', N'Stock Masters', N'/stock/masters', N'Groups, items and units', 64, 0, 1),
  (N'gatepass.entries', N'Gate Pass', N'All Entries', N'/gatepass/all', N'Browse and open gate passes', 30, 0, 0),
  (N'gatepass.missed', N'Gate Pass', N'Missed Gate Pass', N'/gatepass/missed', N'Purchase invoices whose gate pass has not been uploaded', 35, 0, 0),
  (N'gatepass.review', N'Gate Pass', N'Review Queue', N'/gatepass/review', N'OCR review and sign-off', 20, 1, 0),
  (N'reports.mis', N'Managerial Reports', N'Invoice Reconciliation', N'/reports/mis', N'Flipkart invoices traced to receipt, payment and bank', 70, 0, 0),
  (N'reports.purchases', N'Managerial Reports', N'Purchase Vouchers', N'/reports/purchases', N'Every uploaded purchase voucher in one list', 80, 0, 0),
  (N'reports.receipts', N'Managerial Reports', N'Receipt Check', N'/reports/receipts', N'Paid invoices checked against their receipts', 90, 0, 0),
  (N'reports.operational', N'Operational Reports', N'Invoice Reconciliation', N'/reports/pending', N'Invoices waiting too long for an IRN or a payment', 95, 0, 0),
  (N'users.list', N'User Management', N'Users', N'/users', N'Manage staff and guards', 40, 0, 1),
  (N'users.roles', N'User Management', N'Roles & Pages', N'/users/roles', N'Choose which pages each role sees', 50, 0, 1);

INSERT INTO dbo.MapRolePage (RoleKey, PageKey) VALUES
  (N'Admin', N'dashboard'),
  (N'Admin', N'data.uploads'),
  (N'Admin', N'dispatch.labels'),
  (N'Admin', N'stock.entry'),
  (N'Admin', N'stock.view'),
  (N'Admin', N'stock.masters'),
  (N'Admin', N'gatepass.entries'),
  (N'Admin', N'gatepass.missed'),
  (N'Admin', N'gatepass.review'),
  (N'Admin', N'reports.mis'),
  (N'Admin', N'reports.operational'),
  (N'Admin', N'reports.purchases'),
  (N'Admin', N'reports.receipts'),
  (N'Admin', N'users.list'),
  (N'Admin', N'users.roles'),
  (N'DataEntryOperatorInw', N'dashboard'),
  (N'DataEntryOperatorInw', N'gatepass.entries'),
  (N'DataEntryOperatorInw', N'gatepass.missed'),
  (N'Despatch', N'dispatch.labels'),
  (N'Finance', N'dashboard'),
  (N'Finance', N'stock.view'),
  (N'Finance', N'data.uploads'),
  (N'Finance', N'reports.mis'),
  (N'Finance', N'reports.operational'),
  (N'Finance', N'reports.purchases'),
  (N'Finance', N'reports.receipts'),
  (N'OfficeStaff', N'dashboard'),
  (N'OfficeStaff', N'data.uploads'),
  (N'OfficeStaff', N'dispatch.labels'),
  (N'OfficeStaff', N'stock.entry'),
  (N'OfficeStaff', N'stock.view'),
  (N'OfficeStaff', N'gatepass.entries'),
  (N'OfficeStaff', N'gatepass.missed'),
  (N'OfficeStaff', N'gatepass.review'),
  (N'OfficeStaff', N'reports.operational');

INSERT INTO dbo.MstStockUnit (UnitCode, UnitName, AllowsDecimals, IsActive) VALUES
  (N'KG', N'Kilogram', 1, 1),
  (N'G', N'Gram', 1, 1),
  (N'LTR', N'Litre', 1, 1),
  (N'ML', N'Millilitre', 1, 1),
  (N'PCS', N'Pieces', 0, 1),
  (N'MTRS', N'Metre', 1, 1);
