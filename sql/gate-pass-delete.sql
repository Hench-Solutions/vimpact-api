-- Run once on an existing database, straight before deploying the API that needs it.
IF COL_LENGTH('dbo.TrnGatePass', 'DeleteReason') IS NULL
  ALTER TABLE dbo.TrnGatePass ADD
    DeleteReason nvarchar(300) NULL,
    DeletedBy int NULL CONSTRAINT FK_TrnGatePass_DeletedBy REFERENCES dbo.MstUser (UserId),
    DeletedAt datetime NULL;
