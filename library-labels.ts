/** Library discovery uses these values directly as the index title and description. */
export function invalidLibraryLabels(
  id: string,
  labels: Record<string, unknown> | undefined,
) {
  return (["name", "description"] as const).filter((key) => {
    const value = labels?.[key];
    if (typeof value !== "string") return true;
    const text = value.trim();
    const normalized = text.toLowerCase();
    return (
      !/[\p{L}\p{N}]/u.test(text) ||
      Array.from(text).length > 255 ||
      /[\r\n]|<\/?[a-z][^>]*>|\[[^\]]*\]\([^)]*\)/i.test(text) ||
      /^(?:\d+|https?:\/\/\S+|n\/?a|none|null|unknown|untitled|no (?:title|description)(?: available)?)$/i.test(text) ||
      normalized === id.toLowerCase() ||
      (key === "description" &&
        typeof labels?.name === "string" &&
        normalized === labels.name.trim().toLowerCase())
    );
  });
}
