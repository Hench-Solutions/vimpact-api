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

    if (!mobile.trim() || mobile.trim().length !== 10) {
      return validationError(res, "A 10-digit Mobile number is required.");
    }

    switch (mode) {
      case "ValidateMobile":
        return sendEnvelope(res, await validateMobileAction(mobile.trim()));
      case "SetPin":
        if (!pin || String(pin).length !== 4) {
          return validationError(res, "A 4-digit Pin is required for SetPin.");
        }
        return sendEnvelope(
          res,
          await setPinAction(mobile.trim(), String(pin)),
        );
      case "VerifyPin":
        if (!pin || String(pin).length !== 4) {
          return validationError(
            res,
            "A 4-digit Pin is required for VerifyPin.",
          );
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
