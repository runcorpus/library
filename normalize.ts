export function normalizeComparable(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2026.!?'"`()[\]{}:;,/\\|_–—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
