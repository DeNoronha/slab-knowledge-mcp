/**
 * Shared constants for the Slab MCP server.
 */

export const SLAB_API_URL = "https://api.slab.com/v1/graphql";

/** Max characters returned in a single tool response before truncation. */
export const CHARACTER_LIMIT = 25000;

/** Default page size for paginated results. */
export const DEFAULT_PAGE_SIZE = 20;

/** Max page size to prevent runaway responses. */
export const MAX_PAGE_SIZE = 100;

export const SERVER_NAME = "slab-knowledge-mcp";
export const SERVER_VERSION = "0.1.0";
