import { gzipSync } from "node:zlib";

import { Router } from "express";

import { hasPage, requireAuth, requirePage } from "../middleware/auth.js";
import { listMissedGatePasses } from "../services/missedGatePass.js";
import { listPurchases, purchaseItems } from "../services/purchases.js";
import { receiptReport } from "../services/receiptReport.js";
import {
  operationalReport,
  outstanding,
  reconciliation,
  reconciliationParties,
  reconciliationWorking,
} from "../services/reconciliation/report.js";
import { saveWaitDays, waitDays } from "../services/reconciliation/settings.js";
import { PAGES } from "../utils/constants.js";
import { ok, sendEnvelope } from "../utils/response.js";

const router = Router();

/** For replies that grow with the data; Vercel refuses replies over 4.5 MB. */
function compressed(req, res, next) {
  const plain = res.json.bind(res);
  res.json = (body) => {
    res.vary("Accept-Encoding");
    if (!req.acceptsEncodings("gzip")) return plain(body);
    res.set("Content-Encoding", "gzip").type("json");
    return res.send(gzipSync(JSON.stringify(body)));
  };
  next();
}

// Their own pages, so they come before the reconciliation's check below.
const purchasesPage = requirePage(PAGES.purchases);
router.get("/purchases", purchasesPage, compressed, async (req, res) => {
  return sendEnvelope(res, await listPurchases(req.query));
});
router.get("/purchases/items", purchasesPage, async (req, res) => {
  return sendEnvelope(res, await purchaseItems(req.query));
});

router.get(
  "/missed-gate-passes",
  requirePage(PAGES.missedGatePass),
  compressed,
  async (req, res) => {
    return sendEnvelope(res, await listMissedGatePasses(req.query));
  },
);

router.get(
  "/receipts",
  requirePage(PAGES.receipts),
  compressed,
  async (req, res) => {
    return sendEnvelope(res, await receiptReport());
  },
);

router.post(
  "/operational",
  requirePage(PAGES.operational),
  compressed,
  async (req, res) => {
    return sendEnvelope(res, await operationalReport(req.body ?? {}));
  },
);

// Party names only, which both reports filter by.
router.get(
  "/parties",
  requireAuth(
    (access) =>
      hasPage(access, PAGES.reconciliation) ||
      hasPage(access, PAGES.operational),
  ),
  async (req, res) => {
    return sendEnvelope(res, await reconciliationParties());
  },
);

router.use(requirePage(PAGES.reconciliation));

router.post("/reconciliation", compressed, async (req, res) => {
  return sendEnvelope(res, await reconciliation(req.body ?? {}));
});

router.post("/reconciliation/working", async (req, res) => {
  return sendEnvelope(res, await reconciliationWorking(req.body?.bill));
});

router.get("/outstanding", async (req, res) => {
  return sendEnvelope(res, await outstanding(req.query));
});

router.get("/settings", async (req, res) => {
  return ok(res, await waitDays());
});

router.post("/settings", async (req, res) => {
  return sendEnvelope(res, await saveWaitDays(req.body, req.user.userId));
});

export default router;
