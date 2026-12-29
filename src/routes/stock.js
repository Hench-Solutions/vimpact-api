import { Router } from "express";

import { hasPage, requireAuth, requirePage } from "../middleware/auth.js";
import { entryOptions, submitCount } from "../services/stockEntry.js";
import { listMasters, saveMasters } from "../services/stockMasters.js";
import { listDates, viewCount, voidCount } from "../services/stockView.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
const mastersPage = requirePage(PAGES.stockMasters);
const entryPage = requirePage(PAGES.stockEntry);
const viewPage = requirePage(PAGES.stockView);
const entryOrView = requireAuth(
  (access) =>
    hasPage(access, PAGES.stockEntry) || hasPage(access, PAGES.stockView),
);

router.get("/masters", mastersPage, async (req, res) => {
  return sendEnvelope(res, await listMasters(req.query));
});
router.post("/masters", mastersPage, async (req, res) => {
  return sendEnvelope(res, await saveMasters(req.body || {}));
});

router.get("/entry/options", entryOrView, async (req, res) => {
  return sendEnvelope(res, await entryOptions(req.query));
});
router.post("/entry", entryPage, async (req, res) => {
  return sendEnvelope(res, await submitCount(req.body || {}, req.user));
});

router.get("/view/dates", viewPage, async (req, res) => {
  return sendEnvelope(res, await listDates(req.query));
});
router.get("/view", viewPage, async (req, res) => {
  return sendEnvelope(res, await viewCount(req.query));
});
router.post("/view/void", viewPage, async (req, res) => {
  return sendEnvelope(res, await voidCount(req.body || {}, req.user));
});

export default router;
