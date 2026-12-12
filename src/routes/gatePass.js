import { Router } from "express";
import multer from "multer";

import {
  hasPage,
  requireAuth,
  requireGuard,
  requirePage,
} from "../middleware/auth.js";
import {
  completeGatePass,
  deleteGatePass,
  deletePhoto,
  getGatePass,
  getPhotos,
  initiateGatePass,
  listAll,
  listByGuard,
  listPage,
  runOcr,
  saveInvoice,
  searchPurchases,
  submitGatePass,
} from "../services/gatePassService.js";
import { GUARD_ROLE, PAGES } from "../utils/constants.js";
import { sendEnvelope, validationError } from "../utils/response.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 20 },
});

const router = Router();
const entriesPage = requirePage(PAGES.gatePassEntries);
const entriesOrGuard = requireAuth(
  (access) =>
    access.role === GUARD_ROLE || hasPage(access, PAGES.gatePassEntries),
);

router.post("/", requireGuard, upload.any(), async (req, res, next) => {
  try {
    const mode = req.body?.Mode ?? req.body?.mode;
    const guardId = req.user.userId;

    switch (mode) {
      case "InitiateUpload": {
        const photoCount = req.body?.PhotoCount ?? req.body?.photoCount;
        const retryId = num(req.body?.GatePassId ?? req.body?.gatePassId);
        return sendEnvelope(
          res,
          await initiateGatePass(guardId, photoCount, retryId),
        );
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

router.get("/list", requireGuard, async (req, res, next) => {
  try {
    return sendEnvelope(res, await listByGuard(req.user.userId));
  } catch (err) {
    return next(err);
  }
});

router.get("/all", entriesPage, async (req, res, next) => {
  try {
    // With ?page= the reply is one page; without it, the whole list as before.
    return sendEnvelope(
      res,
      req.query.page === undefined ?
        await listAll()
      : await listPage(req.query),
    );
  } catch (err) {
    return next(err);
  }
});

router.get("/:gatePassId", entriesPage, async (req, res, next) => {
  try {
    return sendEnvelope(res, await getGatePass(req.params.gatePassId));
  } catch (err) {
    return next(err);
  }
});

router.get("/:gatePassId/photos", entriesOrGuard, async (req, res, next) => {
  try {
    const gatePassId = Number(req.params.gatePassId);
    // Guards only see photos of their own gate passes.
    const ownerId = req.user.role === GUARD_ROLE ? req.user.userId : null;
    return sendEnvelope(res, await getPhotos(gatePassId, ownerId));
  } catch (err) {
    return next(err);
  }
});

router.post("/ocr", entriesPage, async (req, res, next) => {
  try {
    const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
    return sendEnvelope(res, await runOcr(gatePassId));
  } catch (err) {
    return next(err);
  }
});

router.post("/purchases", entriesPage, async (req, res, next) => {
  try {
    return sendEnvelope(
      res,
      await searchPurchases(req.body?.InvoiceNo, req.body?.VendorName),
    );
  } catch (err) {
    return next(err);
  }
});

router.post("/invoice", entriesPage, async (req, res, next) => {
  try {
    const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
    const invoiceNo = req.body?.InvoiceNo ?? req.body?.invoiceNo ?? null;
    const invoiceDateRaw =
      req.body?.InvoiceDate ?? req.body?.invoiceDate ?? null;
    const vendorName = req.body?.VendorName ?? req.body?.vendorName ?? null;
    const amountRaw = req.body?.Amount ?? req.body?.amount;
    const invoiceDate = invoiceDateRaw ? new Date(invoiceDateRaw) : null;
    const amount =
      amountRaw === undefined || amountRaw === null || amountRaw === "" ?
        null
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
