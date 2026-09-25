import path from "node:path";
import { query, queryFirst, execute, executeScalar } from "../db/index.js";
import { getStorage, tryGetStorage } from "./storage/index.js";
import { extractText } from "./ocrService.js";
import { parseInvoiceFields } from "./invoiceParser.js";
import {
  SUCCESS,
  NO_RECORDS,
  BUSINESS_ERROR,
  MSG_SUCCESS,
  MSG_NO_RECORDS,
  MSG_SAVED,
  MSG_DELETED,
} from "../utils/constants.js";

function mapListItem(row) {
  return {
    gatePassId: row.GatePassId,
    gatePassNo: row.GatePassNo,
    status: row.Status,
    createdAt: row.CreatedAt,
    photoCount: row.PhotoCount,
    firstPhotoUrl: row.FirstPhotoUrl,
    editUsed: !!row.EditUsed,
    guardName: row.GuardName ?? undefined,
    invoiceNo: row.InvoiceNo,
    invoiceDate: row.InvoiceDate,
    vendorName: row.VendorName,
    amount: row.Amount != null ? Number(row.Amount) : null,
    ocrStatus: row.OcrStatus || "pending",
  };
}

async function createGatePassRow(guardId) {
  const sql = `
    DECLARE @Today DATE = CAST(GETDATE() AS DATE);
    DECLARE @Seq INT;
    DECLARE @SeqTable TABLE (LastNo INT);

    MERGE dbo.TrnGatePassCounter WITH (HOLDLOCK) AS target
    USING (SELECT @Today AS CounterDate) AS src
    ON target.CounterDate = src.CounterDate
    WHEN MATCHED THEN
        UPDATE SET LastNo = LastNo + 1
    WHEN NOT MATCHED THEN
        INSERT (CounterDate, LastNo) VALUES (@Today, 1)
    OUTPUT inserted.LastNo INTO @SeqTable;

    SELECT @Seq = LastNo FROM @SeqTable;

    DECLARE @No VARCHAR(12) = CONCAT(FORMAT(@Today, 'ddMMyy'), RIGHT('000' + CAST(@Seq AS VARCHAR(3)), 3));

    INSERT INTO dbo.TrnGatePass (GatePassNo, GuardId, Status, CreatedAt, EditUsed)
    OUTPUT INSERTED.GatePassId, INSERTED.GatePassNo
    VALUES (@No, @GuardId, 'queued', GETDATE(), 0);`;

  const row = await queryFirst(sql, { GuardId: guardId });
  return { gatePassId: row.GatePassId, gatePassNo: row.GatePassNo };
}

async function addPhoto(gatePassId, filePath) {
  await execute(
    `INSERT INTO dbo.TrnGatePassPhoto (GatePassId, FilePath, TakenAt)
     VALUES (@GatePassId, @FilePath, GETDATE());`,
    { GatePassId: gatePassId, FilePath: filePath },
  );
}

export async function initiateGatePass(guardId, photoCount = 1) {
  const count = Math.max(1, Math.min(20, Number(photoCount) || 1));
  const { gatePassId, gatePassNo } = await createGatePassRow(guardId);
  const storage = getStorage();

  const uploadUrls = [];
  for (let i = 1; i <= count; i++) {
    const fileName = `${i}.jpg`;
    const up = await storage.getUploadPresignedUrl(
      gatePassNo,
      fileName,
      "image/jpeg",
    );
    uploadUrls.push({
      index: i,
      fileName,
      relativePath: up.relativePath,
      uploadUrl: up.uploadUrl,
    });
  }

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SUCCESS }],
    responseObj: { gatePassId, gatePassNo, uploadUrls },
  };
}

export async function completeGatePass(gatePassId, guardId, photos = []) {
  const owner = await getOwnerGuardId(gatePassId);
  if (owner == null) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: "Gate pass not found." },
      ],
      responseObj: null,
    };
  }
  if (Number(owner) !== Number(guardId)) {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "This gate pass does not belong to you.",
        },
      ],
      responseObj: null,
    };
  }

  for (const item of photos) {
    const relPath = typeof item === "string" ? item : item?.relativePath;
    if (relPath) {
      await addPhoto(gatePassId, relPath);
    }
  }

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SAVED }],
    responseObj: { gatePassId, status: "queued" },
  };
}

export async function submitGatePass(guardId, photos) {
  const { gatePassId, gatePassNo } = await createGatePassRow(guardId);
  const storage = getStorage();

  let i = 0;
  for (const photo of photos) {
    i += 1;
    const ext = path.extname(photo.originalname || "") || ".jpg";
    const fileName = `${i}${ext}`;
    const relativePath = await storage.writePhoto(
      gatePassNo,
      fileName,
      photo.buffer,
    );
    await addPhoto(gatePassId, relativePath);
  }

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SAVED }],
    responseObj: { gatePassId, gatePassNo, status: "queued" },
  };
}

export async function listByGuard(guardId) {
  const result = await query(
    `SELECT
        gp.GatePassId,
        gp.GatePassNo,
        gp.Status,
        gp.CreatedAt,
        gp.EditUsed,
        gp.InvoiceNo, gp.InvoiceDate, gp.VendorName, gp.Amount, gp.OcrStatus,
        (SELECT COUNT(*) FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1) AS PhotoCount,
        (SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1 ORDER BY PhotoId) AS FirstPhotoUrl
     FROM dbo.TrnGatePass gp
     WHERE gp.GuardId = @GuardId AND gp.IsActive = 1
     ORDER BY gp.CreatedAt DESC`,
    { GuardId: guardId },
  );
  const storage = tryGetStorage();
  const items = await Promise.all(
    (result.recordset || []).map(async (row) => {
      const item = mapListItem(row);
      // Without S3, keep DB relative paths (/gatepass/...) — same as .NET.
      if (item.firstPhotoUrl && storage?.getDownloadPresignedUrl) {
        item.firstPhotoUrl = await storage.getDownloadPresignedUrl(
          item.firstPhotoUrl,
        );
      }
      return item;
    }),
  );
  return {
    errorObj: [
      items.length === 0
        ? { errorCode: NO_RECORDS, errorMessage: MSG_NO_RECORDS }
        : { errorCode: SUCCESS, errorMessage: MSG_SUCCESS },
    ],
    responseObj: items,
  };
}

export async function listAll() {
  const result = await query(`
    SELECT
        gp.GatePassId,
        gp.GatePassNo,
        gp.Status,
        gp.CreatedAt,
        gp.EditUsed,
        u.Name AS GuardName,
        gp.InvoiceNo, gp.InvoiceDate, gp.VendorName, gp.Amount, gp.OcrStatus,
        (SELECT COUNT(*) FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1) AS PhotoCount,
        (SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto p WHERE p.GatePassId = gp.GatePassId AND p.IsActive = 1 ORDER BY PhotoId) AS FirstPhotoUrl
    FROM dbo.TrnGatePass gp
    JOIN dbo.MstUser u ON u.UserId = gp.GuardId
    WHERE gp.IsActive = 1
    ORDER BY gp.CreatedAt DESC`);
  const storage = tryGetStorage();
  const items = await Promise.all(
    (result.recordset || []).map(async (row) => {
      const item = mapListItem(row);
      if (item.firstPhotoUrl && storage?.getDownloadPresignedUrl) {
        item.firstPhotoUrl = await storage.getDownloadPresignedUrl(
          item.firstPhotoUrl,
        );
      }
      return item;
    }),
  );
  return {
    errorObj: [
      items.length === 0
        ? { errorCode: NO_RECORDS, errorMessage: MSG_NO_RECORDS }
        : { errorCode: SUCCESS, errorMessage: MSG_SUCCESS },
    ],
    responseObj: items,
  };
}

export async function getPhotos(gatePassId) {
  const result = await query(
    `SELECT PhotoId, FilePath AS Url FROM dbo.TrnGatePassPhoto
     WHERE GatePassId = @GatePassId AND IsActive = 1
     ORDER BY PhotoId`,
    { GatePassId: gatePassId },
  );
  const storage = tryGetStorage();
  const photos = await Promise.all(
    (result.recordset || []).map(async (r) => {
      const signedUrl = storage?.getDownloadPresignedUrl
        ? await storage.getDownloadPresignedUrl(r.Url)
        : r.Url;
      return {
        photoId: r.PhotoId,
        url: signedUrl || r.Url,
      };
    }),
  );
  return {
    errorObj: [
      photos.length === 0
        ? { errorCode: NO_RECORDS, errorMessage: MSG_NO_RECORDS }
        : { errorCode: SUCCESS, errorMessage: MSG_SUCCESS },
    ],
    responseObj: photos,
  };
}

async function saveInvoiceRow(
  gatePassId,
  invoiceNo,
  invoiceDate,
  vendorName,
  amount,
  ocrStatus,
  rawText,
) {
  return execute(
    `UPDATE dbo.TrnGatePass
     SET InvoiceNo = @InvoiceNo, InvoiceDate = @InvoiceDate, VendorName = @VendorName,
         Amount = @Amount, OcrStatus = @OcrStatus, OcrRawText = COALESCE(@RawText, OcrRawText)
     WHERE GatePassId = @GatePassId`,
    {
      GatePassId: gatePassId,
      InvoiceNo: invoiceNo,
      InvoiceDate: invoiceDate,
      VendorName: vendorName,
      Amount: amount,
      OcrStatus: ocrStatus,
      RawText: rawText,
    },
  );
}

export async function runOcr(gatePassId) {
  const relativePath = await executeScalar(
    `SELECT TOP 1 FilePath FROM dbo.TrnGatePassPhoto
     WHERE GatePassId = @GatePassId AND IsActive = 1
     ORDER BY PhotoId`,
    { GatePassId: gatePassId },
  );

  if (!relativePath) {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "This gate pass has no uploaded documents to read.",
        },
      ],
      responseObj: null,
    };
  }

  const storage = getStorage();
  let imageBytes;
  try {
    imageBytes = await storage.readByRelativePath(relativePath);
  } catch {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "The document file could not be found on the server.",
        },
      ],
      responseObj: null,
    };
  }

  const { rawText, error } = await extractText(imageBytes);
  if (error) {
    await saveInvoiceRow(gatePassId, null, null, null, null, "failed", error);
    return {
      errorObj: [{ errorCode: BUSINESS_ERROR, errorMessage: error }],
      responseObj: null,
    };
  }

  const { invoiceNo, invoiceDate, amount } = parseInvoiceFields(rawText || "");
  const status =
    invoiceNo == null && invoiceDate == null && amount == null
      ? "failed"
      : "ok";

  await saveInvoiceRow(
    gatePassId,
    invoiceNo,
    invoiceDate,
    null,
    amount,
    status,
    rawText,
  );

  // Match .NET: non-null InvoiceObj is Success even when ocrStatus=failed.
  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_SUCCESS }],
    responseObj: {
      gatePassId,
      invoiceNo,
      invoiceDate,
      vendorName: null,
      amount,
      ocrStatus: status,
    },
  };
}

export async function saveInvoice(
  gatePassId,
  invoiceNo,
  invoiceDate,
  vendorName,
  amount,
) {
  const rows = await saveInvoiceRow(
    gatePassId,
    invoiceNo ?? null,
    invoiceDate ?? null,
    vendorName ?? null,
    amount ?? null,
    "manual",
    null,
  );
  return {
    errorObj: [
      rows > 0
        ? { errorCode: SUCCESS, errorMessage: MSG_SAVED }
        : { errorCode: BUSINESS_ERROR, errorMessage: "Gate pass not found." },
    ],
    responseObj: null,
  };
}

async function getOwnerGuardId(gatePassId) {
  return executeScalar(
    `SELECT GuardId FROM dbo.TrnGatePass WHERE GatePassId = @GatePassId`,
    { GatePassId: gatePassId },
  );
}

export async function deleteGatePass(gatePassId, guardId) {
  const owner = await getOwnerGuardId(gatePassId);
  if (owner == null) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: "Gate pass not found." },
      ],
      responseObj: null,
    };
  }
  if (Number(owner) !== Number(guardId)) {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "This gate pass does not belong to you.",
        },
      ],
      responseObj: null,
    };
  }

  const photos = await query(
    `SELECT FilePath FROM dbo.TrnGatePassPhoto WHERE GatePassId = @GatePassId AND IsActive = 1`,
    { GatePassId: gatePassId },
  );
  const storage = getStorage();
  for (const row of photos.recordset || []) {
    if (row.FilePath) {
      try {
        await storage.deleteByRelativePath(row.FilePath);
      } catch (err) {
        console.warn("[storage] delete failed:", row.FilePath, err?.message);
      }
    }
  }

  const rows = await execute(
    `UPDATE dbo.TrnGatePassPhoto SET IsActive = 0 WHERE GatePassId = @GatePassId;
     UPDATE dbo.TrnGatePass SET IsActive = 0 WHERE GatePassId = @GatePassId;`,
    { GatePassId: gatePassId },
  );

  return {
    errorObj: [
      rows > 0
        ? { errorCode: SUCCESS, errorMessage: MSG_DELETED }
        : { errorCode: BUSINESS_ERROR, errorMessage: "Gate pass not found." },
    ],
    responseObj: null,
  };
}

export async function deletePhoto(gatePassId, photoId, guardId) {
  const owner = await getOwnerGuardId(gatePassId);
  if (owner == null) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: "Gate pass not found." },
      ],
      responseObj: null,
    };
  }
  if (Number(owner) !== Number(guardId)) {
    return {
      errorObj: [
        {
          errorCode: BUSINESS_ERROR,
          errorMessage: "This gate pass does not belong to you.",
        },
      ],
      responseObj: null,
    };
  }

  const filePath = await executeScalar(
    `UPDATE dbo.TrnGatePassPhoto SET IsActive = 0 WHERE PhotoId = @PhotoId;
     SELECT FilePath FROM dbo.TrnGatePassPhoto WHERE PhotoId = @PhotoId;`,
    { PhotoId: photoId },
  );

  if (filePath == null) {
    return {
      errorObj: [
        { errorCode: BUSINESS_ERROR, errorMessage: "Photo not found." },
      ],
      responseObj: null,
    };
  }

  const storage = getStorage();
  try {
    await storage.deleteByRelativePath(filePath);
  } catch (err) {
    console.warn("[storage] delete failed:", filePath, err?.message);
  }

  await execute(
    `UPDATE dbo.TrnGatePass SET EditUsed = 1 WHERE GatePassId = @GatePassId`,
    {
      GatePassId: gatePassId,
    },
  );

  return {
    errorObj: [{ errorCode: SUCCESS, errorMessage: MSG_DELETED }],
    responseObj: null,
  };
}
