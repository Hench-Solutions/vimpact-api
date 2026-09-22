import { Router } from "express";
import multer from "multer";
import { requireAuth } from "../middleware/auth.js";
import {
  initiateGatePass,
  completeGatePass,
  submitGatePass,
  listByGuard,
  listAll,
  getPhotos,
  runOcr,
  saveInvoice,
  deleteGatePass,
  deletePhoto,
} from "../services/gatePassService.js";
import { sendEnvelope, validationError } from "../utils/response.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 20 },
});

const router = Router();

router.post("/", requireAuth, upload.any(), async (req, res, next) => {
  try {
    const mode = req.body?.Mode ?? req.body?.mode;
    const guardId = req.user.guardId;

    switch (mode) {
      case "InitiateUpload": {
        const photoCount = Math.max(
          1,
          Math.min(
            20,
            Number(req.body?.PhotoCount ?? req.body?.photoCount ?? 1),
          ),
        );
        return sendEnvelope(res, await initiateGatePass(guardId, photoCount));
      }
      case "CompleteUpload": {
        const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
        if (gatePassId == null)
          return validationError(
            res,
            "GatePassId is required for CompleteUpload.",
          );
        let photos = req.body?.Photos ?? req.body?.photos ?? [];
        if (typeof photos === "string") {
          try {
            photos = JSON.parse(photos);
          } catch {
            photos = [photos];
          }
        }
        return sendEnvelope(
          res,
          await completeGatePass(gatePassId, guardId, photos),
        );
      }
      case "Add": {
        const photos = (req.files || []).filter(
          (f) => f.fieldname === "Photos" || f.fieldname === "photos",
        );
        return sendEnvelope(res, await submitGatePass(guardId, photos));
      }
      case "Delete": {
        const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
        if (gatePassId == null)
          return validationError(res, "GatePassId is required for Delete.");
        return sendEnvelope(res, await deleteGatePass(gatePassId, guardId));
      }
      case "DeletePhoto": {
        const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
        const photoId = num(req.body?.PhotoId ?? req.body?.photoId);
        if (gatePassId == null || photoId == null) {
          return validationError(
            res,
            "GatePassId and PhotoId are required for DeletePhoto.",
          );
        }
        return sendEnvelope(
          res,
          await deletePhoto(gatePassId, photoId, guardId),
        );
      }
      default:
        return validationError(
          res,
          `Unknown Mode '${mode}'. Expected InitiateUpload, CompleteUpload, Add, Delete, or DeletePhoto.`,
        );
    }
  } catch (err) {
    return next(err);
  }
});

router.post("/initiate", requireAuth, async (req, res, next) => {
  try {
    const photoCount = Math.max(
      1,
      Math.min(20, Number(req.body?.PhotoCount ?? req.body?.photoCount ?? 1)),
    );
    return sendEnvelope(
      res,
      await initiateGatePass(req.user.guardId, photoCount),
    );
  } catch (err) {
    return next(err);
  }
});

router.post("/complete", requireAuth, async (req, res, next) => {
  try {
    const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
    if (gatePassId == null)
      return validationError(res, "GatePassId is required.");
    let photos = req.body?.Photos ?? req.body?.photos ?? [];
    if (typeof photos === "string") {
      try {
        photos = JSON.parse(photos);
      } catch {
        photos = [photos];
      }
    }
    return sendEnvelope(
      res,
      await completeGatePass(gatePassId, req.user.guardId, photos),
    );
  } catch (err) {
    return next(err);
  }
});

router.get("/list", requireAuth, async (req, res, next) => {
  try {
    return sendEnvelope(res, await listByGuard(req.user.guardId));
  } catch (err) {
    return next(err);
  }
});

// Office app has no guard JWT
router.get("/all", async (req, res, next) => {
  try {
    return sendEnvelope(res, await listAll());
  } catch (err) {
    return next(err);
  }
});

router.get("/:gatePassId/photos", async (req, res, next) => {
  try {
    const gatePassId = Number(req.params.gatePassId);
    return sendEnvelope(res, await getPhotos(gatePassId));
  } catch (err) {
    return next(err);
  }
});

router.post("/ocr", async (req, res, next) => {
  try {
    const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
    return sendEnvelope(res, await runOcr(gatePassId));
  } catch (err) {
    return next(err);
  }
});

router.post("/invoice", async (req, res, next) => {
  try {
    const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
    const invoiceNo = req.body?.InvoiceNo ?? req.body?.invoiceNo ?? null;
    const invoiceDateRaw =
      req.body?.InvoiceDate ?? req.body?.invoiceDate ?? null;
    const vendorName = req.body?.VendorName ?? req.body?.vendorName ?? null;
    const amountRaw = req.body?.Amount ?? req.body?.amount;
    const invoiceDate = invoiceDateRaw ? new Date(invoiceDateRaw) : null;
    const amount =
      amountRaw === undefined || amountRaw === null || amountRaw === ""
        ? null
        : Number(amountRaw);

    return sendEnvelope(
      res,
      await saveInvoice(gatePassId, invoiceNo, invoiceDate, vendorName, amount),
    );
  } catch (err) {
    return next(err);
  }
});

function num(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export default router;
