import { Router } from "express";

import { requirePage } from "../middleware/auth.js";
import {
  addCount,
  entryOptions,
  listDrafts,
  publishDrafts,
  removeDraft,
} from "../services/stockEntry.js";
import { editEntry } from "../services/stockLine.js";
import { listMasters, saveMasters } from "../services/stockMasters.js";
import {
  editCount,
  listDates,
  viewCount,
  voidCount,
} from "../services/stockView.js";
import { PAGES } from "../utils/constants.js";
import { sendEnvelope } from "../utils/response.js";

const router = Router();
const mastersPage = requirePage(PAGES.stockMasters);
const entryPage = requirePage(PAGES.stockEntry);
const viewPage = requirePage(PAGES.stockView);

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

router.get("/entry/drafts", entryPage, async (req, res) => {
  return sendEnvelope(res, await listDrafts());
});
router.post("/entry/edit", entryPage, async (req, res) => {
  return sendEnvelope(res, await editEntry(req.body || {}, false));
});
router.post("/entry/publish", entryPage, async (req, res) => {
  return sendEnvelope(res, await publishDrafts(req.body || {}, req.user));
});
router.post("/entry/remove", entryPage, async (req, res) => {
  return sendEnvelope(res, await removeDraft(req.body || {}, req.user));
});

router.get("/view/dates", viewPage, async (req, res) => {
  return sendEnvelope(res, await listDates());
});
router.get("/view", viewPage, async (req, res) => {
  return sendEnvelope(res, await viewCount(req.query));
});
router.get("/view/options", viewPage, async (req, res) => {
  return sendEnvelope(res, await entryOptions());
});
router.post("/view/edit", viewPage, async (req, res) => {
  return sendEnvelope(res, await editCount(req.body || {}, req.user));
});
router.post("/view/void", viewPage, async (req, res) => {
  return sendEnvelope(res, await voidCount(req.body || {}, req.user));
});

export default router;
