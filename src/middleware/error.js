/** A request the server could not read keeps its 4xx; anything else is logged, not shown. */
export function errorHandler(err, _req, res, _next) {
  const asked = err?.status ?? err?.statusCode;
  const bad = asked >= 400 && asked < 500;
  if (!bad) console.error(err);
  const status = bad ? asked : 500;
  res.status(status).json({
    errorObj: [
      {
        errorCode: status,
        errorMessage:
          bad ?
            "The request could not be read."
          : "Something went wrong. Please try again.",
      },
    ],
    responseObj: null,
  });
}
