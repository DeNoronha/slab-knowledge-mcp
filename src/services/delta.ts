/**
 * Quill Delta → Markdown rendering for read tools.
 *
 * Background:
 *   Slab's API returns Post.content as a JSON-encoded **array** of Quill ops
 *   (NOT a `{ ops: [...] }` envelope — that's a common pitfall).
 *
 *   For writes we no longer need the reverse direction: the Slab `syncPost`
 *   mutation accepts markdown directly with `format: MARKDOWN`. So this file
 *   only handles the read side.
 *
 * The renderer is best-effort and covers the formatting Slab actually emits:
 *   headings, bold/italic/strike/code, links, bullet/ordered lists,
 *   blockquotes, code blocks, dividers. Tables and other embeds appear as
 *   placeholders — visit the post in Slab to see the full rendering.
 */

interface DeltaOp {
  insert?: string | Record<string, unknown>;
  attributes?: Record<string, unknown>;
}

/**
 * Convert a Slab post's `content` field to markdown.
 *
 * Accepts the value in any of the three shapes Slab has historically used:
 *   - JSON string of an ops array  (current API)
 *   - JSON string of `{ ops: [...] }` envelope  (legacy)
 *   - already-parsed array or envelope object
 *   - null/undefined/empty string  → returns ""
 */
export function deltaToMarkdown(input: unknown): string {
  if (input == null || input === "") return "";

  let ops: DeltaOp[];
  try {
    ops = normaliseOps(input);
  } catch {
    // If the content can't be parsed, return it verbatim if it's a string —
    // some very old/simple posts store plain text.
    return typeof input === "string" ? input : "";
  }
  if (ops.length === 0) return "";

  // Walk ops, splitting on newlines. The newline op carries the *line-level*
  // attribute (header / list / blockquote / code-block); inline attributes
  // travel with the text op they're attached to.
  let buffer = "";
  const lines: string[] = [];
  type LineAttr = Record<string, unknown> | undefined;
  const lineAttrs: LineAttr[] = [];

  for (const op of ops) {
    if (typeof op.insert !== "string") {
      // Embed (image, divider, table, etc.) — show a marker.
      buffer += embedPlaceholder(op.insert);
      continue;
    }
    const parts = op.insert.split("\n");
    for (let i = 0; i < parts.length; i++) {
      buffer += applyInline(parts[i] ?? "", op.attributes);
      if (i < parts.length - 1) {
        lines.push(buffer);
        lineAttrs.push(op.attributes);
        buffer = "";
      }
    }
  }
  if (buffer.length > 0) {
    lines.push(buffer);
    lineAttrs.push(undefined);
  }

  const out: string[] = [];
  let lastBlank = false;
  for (let i = 0; i < lines.length; i++) {
    const rendered = renderLine(lines[i] ?? "", lineAttrs[i]);
    // Collapse multiple consecutive blank lines so the markdown stays tidy.
    const isBlank = rendered.trim() === "";
    if (isBlank && lastBlank) continue;
    out.push(rendered);
    lastBlank = isBlank;
  }
  return out.join("\n").trim() + "\n";
}

/* -------------------------------------------------------------------------- */

function normaliseOps(input: unknown): DeltaOp[] {
  let value: unknown = input;
  if (typeof value === "string") {
    value = JSON.parse(value);
  }
  if (Array.isArray(value)) return value as DeltaOp[];
  if (value && typeof value === "object" && Array.isArray((value as { ops?: unknown }).ops)) {
    return (value as { ops: DeltaOp[] }).ops;
  }
  return [];
}

function applyInline(text: string, attrs: Record<string, unknown> | undefined): string {
  if (!text || !attrs) return text;
  let s = text;
  if (attrs.code) s = `\`${s}\``;
  if (attrs.bold) s = `**${s}**`;
  if (attrs.italic) s = `*${s}*`;
  if (attrs.strike) s = `~~${s}~~`;
  if (typeof attrs.link === "string") s = `[${s}](${attrs.link})`;
  return s;
}

function renderLine(text: string, attrs: Record<string, unknown> | undefined): string {
  if (!attrs) return text;
  if (typeof attrs.header === "number") {
    const level = Math.min(Math.max(attrs.header, 1), 6);
    return "#".repeat(level) + " " + text;
  }
  if (attrs.list === "bullet") return `- ${text}`;
  if (attrs.list === "ordered") return `1. ${text}`;
  if (attrs.list === "checked") return `- [x] ${text}`;
  if (attrs.list === "unchecked") return `- [ ] ${text}`;
  if (attrs.blockquote) return `> ${text}`;
  if (typeof attrs["code-block"] !== "undefined") return "    " + text;
  return text;
}

function embedPlaceholder(insert: string | Record<string, unknown> | undefined): string {
  if (insert && typeof insert === "object") {
    const keys = Object.keys(insert);
    if (keys.length > 0) return `[embed: ${keys[0]}]`;
  }
  return "[embed]";
}
