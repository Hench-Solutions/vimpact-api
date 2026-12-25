import { Router } from "express";

import {
  MSG_NO_PIN,
  validateMobileAction,
  verifyPinAction,
} from "../services/authService.js";
import { refused, sendEnvelope, validationError } from "../utils/response.js";

const router = Router();

router.post("/", async (req, res) => {
  const mode = req.body?.Mode ?? req.body?.mode;
  const mobile = String(req.body?.Mobile ?? req.body?.mobile ?? "");
  const pin = req.body?.Pin ?? req.body?.pin;

  if (!/^\d{10}$/.test(mobile.trim())) {
    return validationError(res, "A 10-digit mobile number is required.");
  }

  switch (mode) {
    case "ValidateMobile":
      return sendEnvelope(res, await validateMobileAction(mobile.trim()));
    // Older app copies offer this; only the office sets a PIN now.
    case "SetPin":
      return sendEnvelope(res, refused(MSG_NO_PIN));
    case "VerifyPin":
      if (!/^\d{4}$/.test(String(pin))) {
        return validationError(res, "A 4-digit PIN is required.");
      }
      return sendEnvelope(
        res,
        await verifyPinAction(mobile.trim(), String(pin)),
      );
    default:
      return validationError(
        res,
        `Unknown Mode '${mode}'. Expected ValidateMobile or VerifyPin.`,
      );
  }
});

export default router;
