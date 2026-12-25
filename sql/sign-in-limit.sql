-- Run once on an existing database, straight before deploying the API that needs it.
IF COL_LENGTH('dbo.MstUser', 'FailedLogins') IS NULL
  ALTER TABLE dbo.MstUser ADD
    FailedLogins int NOT NULL CONSTRAINT DF_MstUser_FailedLogins DEFAULT 0,
    LockedUntil datetime NULL;
