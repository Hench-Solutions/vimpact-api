import {
  SUCCESS,
  NO_RECORDS,
  UNAUTHORIZED,
  VALIDATION_ERROR,
} from './constants.js';

/**
 * Map ErrorObj.ErrorCode → HTTP status (0→200, 1→204, 401→401, 644→400, else→422).
 * Body uses camelCase errorObj / responseObj for existing clients.
 */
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

export function ok(res, responseObj, message = 'Record found.') {
  return sendEnvelope(res, {
    errorObj: [{ errorCode: SUCCESS, errorMessage: message }],
    responseObj,
  });
}

export function fail(res, errorCode, errorMessage, responseObj = null) {
  return sendEnvelope(res, {
    errorObj: [{ errorCode, errorMessage }],
    responseObj,
  });
}

export function validationError(res, message) {
  return fail(res, VALIDATION_ERROR, message);
}
