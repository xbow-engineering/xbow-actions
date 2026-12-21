/**
 * `ActionError` is a problem the user can fix, such as bad input or a locked
 * asset, and fails the step with only its message. `XbowApiError` is a non-2xx
 * response from the XBOW API.
 */

export class ActionError extends Error {
  override readonly name = "ActionError";
}

export class XbowApiError extends Error {
  override readonly name = "XbowApiError";

  constructor(
    readonly method: string,
    readonly path: string,
    readonly status: number,
    readonly code: string | undefined,
    message: string,
    readonly requestId: string | undefined,
  ) {
    super(
      `XBOW API ${method} ${path} failed with ${status}${code ? ` ${code}` : ""}: ${message}` +
        (requestId ? ` (request ${requestId})` : ""),
    );
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
