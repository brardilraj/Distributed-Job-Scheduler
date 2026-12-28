/**
 * Reduces an error message to a stable signature, so that two failures with the
 * same cause match even when IDs, ports or durations differ. HTTP status codes
 * are kept, because a 401 and a 500 are different problems.
 */
export function errorSignature(message: string | null | undefined): string {
  if (!message) return "unknown";
  return (
    message
      .split("\n")[0]!
      .toLowerCase()
      // Keep the host of a URL, drop credentials, path and query.
      .replace(/\b([a-z][a-z0-9+.-]*):\/\/(?:[^\s/@]*@)?([^\s/?#"'<>]+)[^\s"'<>]*/g, "$1://$2")
      // Node may try either loopback address first, and it is the same failure.
      .replace(/(^|[\s[(])::1(?=[\]:\s]|$)/g, (_, before: string) => `${before}127.0.0.1`)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
      .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/g, "<id>")
      .replace(/(\bhttp )?(\d+(?:\.\d+)*)/g, (match, http: string | undefined, digits: string) =>
        http && digits.length === 3 ? match : `${http ?? ""}<n>`
      )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300)
  );
}
