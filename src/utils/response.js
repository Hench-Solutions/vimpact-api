import {
  BUSINESS_ERROR,
  FORBIDDEN,
  MSG_NO_RECORDS,
  MSG_SUCCESS,
  NO_RECORDS,
  SUCCESS,
  UNAUTHORIZED,
  VALIDATION_ERROR,
} from "./constants.js";

/** The envelope every service returns and sendEnvelope sends. */
export const envelope = (errorCode, errorMessage, responseObj = null) => ({
  errorObj: [{ errorCode, errorMessage }],
  responseObj,
});

export const succeeded = (responseObj, errorMessage = MSG_SUCCESS) =>
  envelope(SUCCESS, errorMessage, responseObj);

/** A business rule said no (422), unless another code is given. */
export const refused = (errorMessage, errorCode = BUSINESS_ERROR) =>
  envelope(errorCode, errorMessage);

/** A list reply: "no records" (204) when there is nothing in it. */
export const listed = (items) =>
  items.length === 0 ?
    envelope(NO_RECORDS, MSG_NO_RECORDS, items)
  : succeeded(items);

/** Map ErrorCode → HTTP status: 0→200, 1→204, 401→401, 403→403, 644→400, else→422. */
export function sendEnvelope(res, { errorObj = [], responseObj = null } = {}) {
  const first = errorObj[0];
  let status = 200;

  if (first) {
    switch (first.errorCode) {
      case SUCCESS:
        status = 200;
        break;
      case NO_RECORDS:
        status = 204;
        break;
      case UNAUTHORIZED:
        status = 401;
        break;
      case FORBIDDEN:
        status = 403;
        break;
      case VALIDATION_ERROR:
        status = 400;
        break;
      default:
        status = 422;
        break;
    }
  }

  if (status === 204) {
    return res.status(204).send();
  }

  return res.status(status).json({ errorObj, responseObj });
}

export const ok = (res, responseObj, message) =>
  sendEnvelope(res, succeeded(responseObj, message));

export const fail = (res, errorCode, errorMessage, responseObj = null) =>
  sendEnvelope(res, envelope(errorCode, errorMessage, responseObj));

export function validationError(res, message) {
  return fail(res, VALIDATION_ERROR, message);
}
