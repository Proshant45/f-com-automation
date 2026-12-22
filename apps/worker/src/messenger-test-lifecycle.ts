export function stopTestOnFenceFailure(
  client: { on(event: "error", listener: (error: Error) => void): unknown },
  stop: AbortController,
  reportFailure: (error: Error) => void,
) {
  // Checked-out clients do not have the pool's idle error listener. Keep this
  // listener for the client's lifetime; the owner destroys it on release.
  client.on("error", (error) => {
    stop.abort();
    reportFailure(error);
  });
}
