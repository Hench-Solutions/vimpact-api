import { Router } from "express";

import {
  setPinAction,
  validateMobileAction,
  verifyPinAction,
} from "../services/authService.js";
import { sendEnvelope, validationError } from "../utils/response.js";

const router = Router();

router.post("/", async (req, res, next) => {
  try {
    const mode = req.body?.Mode ?? req.body?.mode;
    const mobile = String(req.body?.Mobile ?? req.body?.mobile ?? "");
    const pin = req.body?.Pin ?? req.body?.pin;

    if (!/^\d{10}$/.test(mobile.trim())) {
      return validationError(res, "A 10-digit mobile number is required.");
    }

    switch (mode) {
      case "ValidateMobile":
        return sendEnvelope(res, await validateMobileAction(mobile.trim()));
      case "SetPin":
        if (!/^\d{4}$/.test(String(pin))) {
          return validationError(res, "A 4-digit PIN is required.");
        }
        return sendEnvelope(
          res,
          await setPinAction(mobile.trim(), String(pin)),
        );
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
          `Unknown Mode '${mode}'. Expected ValidateMobile, SetPin, or VerifyPin.`,
        );
    }
  } catch (err) {
    return next(err);
  }
});

export default router;
