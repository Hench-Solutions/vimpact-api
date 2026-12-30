import { Router } from "express";

import { hasPage, requireAuth, requirePage } from "../middleware/auth.js";
import { addCount, entryOptions } from "../services/stockEntry.js";
import { listMasters, saveMasters } from "../services/stockMasters.js";
import { listDates, viewCount, voidCount } from "../services/stockView.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
const mastersPage = requirePage(PAGES.stockMasters);
const entryPage = requirePage(PAGES.stockEntry);
// Either key opens the one stock page; only stock.entry may add to it.
const entryOrView = requireAuth(
  (access) =>
    hasPage(access, PAGES.stockEntry) || hasPage(access, PAGES.stockView),
);

router.get("/masters", mastersPage, async (req, res) => {
  return sendEnvelope(res, await listMasters());
});
router.post("/masters", mastersPage, async (req, res) => {
  return sendEnvelope(res, await saveMasters(req.body || {}));
});

router.get("/entry/options", entryPage, async (req, res) => {
  return sendEnvelope(res, await entryOptions());
});
router.post("/entry", entryPage, async (req, res) => {
  return sendEnvelope(res, await addCount(req.body || {}, req.user));
});

router.get("/view/dates", entryOrView, async (req, res) => {
  return sendEnvelope(res, await listDates());
});
router.get("/view", entryOrView, async (req, res) => {
  return sendEnvelope(res, await viewCount(req.query));
});
router.post("/view/void", entryOrView, async (req, res) => {
  return sendEnvelope(res, await voidCount(req.body || {}, req.user));
});

export default router;
