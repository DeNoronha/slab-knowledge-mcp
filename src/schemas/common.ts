/**
 * Shared Zod schemas for tool input validation.
 *
 * Keeping these centralised avoids drift between tools and means a
 * pagination/format change happens in exactly one place.
 */

import { z } from "zod";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "../constants.js";

export const ResponseFormatSchema = z
  .enum(["markdown", "json"])
  .default("markdown")
  .describe(
    "Output format. 'markdown' is human/LLM-friendly; 'json' returns the raw structured data.",
  );

export const PaginationSchema = {
  first: z
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_SIZE)
    .default(DEFAULT_PAGE_SIZE)
    .describe(`Page size, 1–${MAX_PAGE_SIZE} (default ${DEFAULT_PAGE_SIZE}).`),
  after: z
    .string()
    .optional()
    .describe(
      "Opaque cursor returned by a previous call's pageInfo.endCursor. Omit on the first page.",
    ),
};

/**
 * Slab post identifiers can be either a UUID-style id or a URL like
 * https://team.slab.com/posts/some-slug-abc123. Tools accept either
 * and resolve the URL to an id using extractPostId().
 */
export const PostIdOrUrlSchema = z
  .string()
  .min(1)
  .describe(
    "Slab post ID (e.g. 'abc123') or full post URL (e.g. 'https://acme.slab.com/posts/title-abc123').",
  );

export const TopicIdSchema = z
  .string()
  .min(1)
  .describe("Slab topic ID.");

export const UserIdSchema = z
  .string()
  .min(1)
  .describe("Slab user ID.");
