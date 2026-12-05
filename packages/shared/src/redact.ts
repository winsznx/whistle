const URL_PATTERN = /\b(https?|wss?):\/\/[^\s"'<>]+/gi;

/**
 * Replaces every http(s) or ws(s) URL in `text` with its scheme and host only.
 * RPC providers put API keys in the path, query or userinfo, and viem error messages quote the request URL.
 */
export function redactUrls(text: string): string {
  return text.replace(URL_PATTERN, (match) => {
    try {
      const url = new URL(match);
      return `${url.protocol}//${url.host}/<redacted>`;
    } catch {
      return "<redacted url>";
    }
  });
}

/** Error text that is safe to log or store: the message (or the value as a string) with URLs redacted. */
export function errorText(err: unknown): string {
  return redactUrls(err instanceof Error ? err.message : String(err));
}
