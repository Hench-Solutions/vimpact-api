/** Global exception handler — same envelope as .NET UseExceptionHandler. */
export function errorHandler(err, _req, res, _next) {
  console.error(err);
  const msg = err?.message || 'An unexpected error occurred.';
  res.status(500).json({
    errorObj: [{ errorCode: 500, errorMessage: msg }],
    responseObj: null,
  });
}
