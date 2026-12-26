import { Router } from "express";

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
  hideGatePass,
  initiateGatePass,
  listByGuard,
  listPage,
  runOcr,
  saveInvoice,
  searchPurchases,
} from "../services/gatePassService.js";
import { GUARD_ROLE, PAGES } from "../utils/constants.js";
import { sendEnvelope, validationError } from "../utils/response.js";

const router = Router();
const entriesPage = requirePage(PAGES.gatePassEntries);
const entriesOrGuard = requireAuth(
  (access) =>
    access.role === GUARD_ROLE || hasPage(access, PAGES.gatePassEntries),
);

router.post("/", requireGuard, async (req, res) => {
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
      return sendEnvelope(res, await deletePhoto(gatePassId, photoId, guardId));
    }
    default:
      return validationError(
        res,
        `Unknown Mode '${mode}'. Expected InitiateUpload, CompleteUpload, Delete, or DeletePhoto.`,
      );
  }
});

router.get("/list", requireGuard, async (req, res) => {
  return sendEnvelope(res, await listByGuard(req.user.userId));
});

router.get("/all", entriesPage, async (req, res) => {
  return sendEnvelope(res, await listPage(req.query));
});

router.get("/:gatePassId", entriesPage, async (req, res) => {
  return sendEnvelope(res, await getGatePass(req.params.gatePassId));
});

router.get("/:gatePassId/photos", entriesOrGuard, async (req, res) => {
  const gatePassId = Number(req.params.gatePassId);
  if (!Number.isInteger(gatePassId) || gatePassId <= 0)
    return validationError(res, "A gate pass id is a whole number.");
  // Guards only see photos of their own gate passes.
  const ownerId = req.user.role === GUARD_ROLE ? req.user.userId : null;
  return sendEnvelope(res, await getPhotos(gatePassId, ownerId));
});

router.post("/ocr", entriesPage, async (req, res) => {
  const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
  return sendEnvelope(res, await runOcr(gatePassId));
});

router.post("/purchases", entriesPage, async (req, res) => {
  return sendEnvelope(
    res,
    await searchPurchases(req.body?.InvoiceNo, req.body?.VendorName),
  );
});

router.post("/delete", entriesPage, async (req, res) => {
  const gatePassId = num(req.body?.GatePassId);
  if (gatePassId == null)
    return validationError(res, "GatePassId is required.");
  return sendEnvelope(
    res,
    await hideGatePass(gatePassId, req.user.userId, req.body?.Reason),
  );
});

router.post("/invoice", entriesPage, async (req, res) => {
  const gatePassId = num(req.body?.GatePassId ?? req.body?.gatePassId);
  const invoiceNo = req.body?.InvoiceNo ?? req.body?.invoiceNo ?? null;
  const invoiceDateRaw = req.body?.InvoiceDate ?? req.body?.invoiceDate ?? null;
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
});

function num(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export default router;
