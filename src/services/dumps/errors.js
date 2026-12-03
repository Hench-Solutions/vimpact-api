/** The file cannot be saved as it is; `details` lists what to fix. */
export class DumpFileError extends Error {
  constructor(message, details = []) {
    super(message);
    this.details = details;
  }
}
