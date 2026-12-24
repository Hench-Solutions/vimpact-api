import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  reconciliation,
  reconciliationParties,
  reconciliationWorking,
} from "../services/reconciliation/report.js";
import { saveWaitDays, waitDays } from "../services/reconciliation/settings.js";
import { PAGES } from "../utils/constants.js";
import { ok, sendEnvelope } from "../utils/response.js";

const router = Router();
router.use(requirePage(PAGES.reconciliation));

router.post("/reconciliation", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliation(req.body ?? {}));
  } catch (err) {
    return next(err);
  }
});

router.post("/reconciliation/working", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliationWorking(req.body?.bill));
  } catch (err) {
    return next(err);
  }
});

router.get("/parties", async (req, res, next) => {
  try {
    return sendEnvelope(res, await reconciliationParties());
  } catch (err) {
    return next(err);
  }
});

router.get("/settings", async (req, res, next) => {
  try {
    return ok(res, await waitDays());
  } catch (err) {
    return next(err);
  }
});

router.post("/settings", async (req, res, next) => {
  try {
    return sendEnvelope(res, await saveWaitDays(req.body, req.user.userId));
  } catch (err) {
    return next(err);
  }
});

export default router;
