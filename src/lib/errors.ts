export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** A problem in the file itself. Retrying can't fix it, so the job isn't retried. */
export class BadFileError extends Error {}
