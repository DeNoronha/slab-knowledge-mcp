/**
 * Slab post URLs look like:
 *   https://{team}.slab.com/posts/some-title-slug-{id}
 *
 * The id is the trailing segment after the last hyphen. We accept either a
 * raw id or a full URL in tool inputs to make life easier for both humans
 * and LLMs that paste links.
 */
export function extractPostId(idOrUrl: string): string {
  const trimmed = idOrUrl.trim();
  if (!trimmed.startsWith("http")) return trimmed;

  try {
    const url = new URL(trimmed);
    // Path looks like /posts/<slug-with-hyphens-and-id>
    const match = url.pathname.match(/\/posts\/([^/]+)/);
    if (!match || !match[1]) return trimmed;
    const slug = match[1];
    // The id is the last hyphen-separated segment
    const lastHyphen = slug.lastIndexOf("-");
    return lastHyphen >= 0 ? slug.slice(lastHyphen + 1) : slug;
  } catch {
    return trimmed;
  }
}
