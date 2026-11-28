export const SUCCESS = 0;
export const NO_RECORDS = 1;
export const RECORD_NOT_FOUND = 2;
export const VALIDATION_ERROR = 644;
export const BUSINESS_ERROR = 9999;
export const UNAUTHORIZED = 401;

export const MSG_SUCCESS = "Record found.";
export const MSG_NO_RECORDS = "No records found.";
export const MSG_UNAUTHORIZED = "Unauthorized access.";
export const MSG_SESSION_EXPIRED = "Session expired. Please log in again.";
export const MSG_ACCOUNT_DEACTIVATED =
  "This account has been deactivated. Contact your office.";
export const MSG_SERVER_ERROR =
  "An unexpected error occurred. Please try again.";
export const MSG_SAVED = "Record saved successfully.";
export const MSG_DELETED = "Record deleted successfully.";
export const MSG_MOBILE_NOT_FOUND =
  "This mobile number is not registered. Ask your office to add it.";
export const MSG_PIN_ALREADY_SET = "PIN already set for this account.";
export const MSG_INCORRECT_PIN = "Incorrect PIN.";

/** ClaimTypes.NameIdentifier URI — required for JWT interchange with the .NET API. */
export const CLAIM_NAME_ID =
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier";
/** ClaimTypes.Name URI — required for JWT interchange with the .NET API. */
export const CLAIM_NAME =
  "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name";
