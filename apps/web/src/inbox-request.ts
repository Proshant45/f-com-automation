export async function readInbox(
  path: string,
  signal: AbortSignal,
  request: typeof fetch = fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await request(path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
  } catch (cause) {
    // Query cancellation is intentional; leave it distinguishable from a failed read.
    if (signal.aborted) throw cause;
    throw new Error("The inbox couldn’t be reached. Check your connection and try again.", {
      cause,
    });
  }
  if (!response.ok)
    throw new Error(
      response.status === 401 || response.status === 404
        ? "Access is unavailable. Refresh your session."
        : "The inbox couldn’t load. Please try again.",
    );
  return response.json();
}
