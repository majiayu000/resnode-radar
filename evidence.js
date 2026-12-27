// A catalog ID (for example, "pid=403") is not an HTTP response status.
export function mentionsBlockedFetch(evidence) {
  return /\bblocked\b|被阻断|\bHTTP(?:\/\d+(?:\.\d+)?)?\s+(?:status\s+)?(?:403|429)\b/i.test(evidence);
}
