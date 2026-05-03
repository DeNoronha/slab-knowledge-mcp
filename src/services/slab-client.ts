/**
 * Slab GraphQL API client.
 *
 * Wraps graphql-request with:
 *   - Auth via the raw token (Slab does NOT use the "Bearer " prefix)
 *   - A non-default User-Agent (Cloudflare blocks default urllib/node UAs
 *     in front of Slab with HTTP 403 / "error code: 1010")
 *   - Centralised error mapping with friendly messages for the most common
 *     symptoms surfaced during the SWI Elements.cloud migration.
 */

import { GraphQLClient, ClientError } from "graphql-request";
import { SLAB_API_URL, SERVER_NAME, SERVER_VERSION } from "../constants.js";
import { SlabApiError } from "../types.js";

let _client: GraphQLClient | null = null;

/**
 * Lazy-initialise a singleton GraphQL client.
 * Reads SLAB_API_TOKEN from the environment exactly once.
 */
export function getSlabClient(): GraphQLClient {
  if (_client) return _client;

  const token = process.env.SLAB_API_TOKEN;
  if (!token || token.trim() === "") {
    throw new SlabApiError(
      "SLAB_API_TOKEN environment variable is not set. " +
        "Generate a token in Slab → admin → API tokens and add it to your MCP server config.",
      "MISSING_TOKEN",
    );
  }

  _client = new GraphQLClient(SLAB_API_URL, {
    headers: {
      // IMPORTANT: Slab uses the raw token, NOT "Bearer <token>".
      Authorization: token.trim(),
      "Content-Type": "application/json",
      // IMPORTANT: Slab is fronted by Cloudflare, which blocks the default
      // Node/urllib User-Agent with a 1010 error. Any descriptive UA works.
      "User-Agent": `${SERVER_NAME}/${SERVER_VERSION}`,
    },
  });

  return _client;
}

/** Reset the client — useful in tests. Not exported in the public API. */
export function _resetSlabClient(): void {
  _client = null;
}

/**
 * Execute a GraphQL request with friendly error mapping.
 */
export async function slabRequest<TResult, TVars extends object = object>(
  query: string,
  variables?: TVars,
): Promise<TResult> {
  const client = getSlabClient();
  try {
    return await client.request<TResult>(query, variables ?? ({} as TVars));
  } catch (err) {
    throw mapClientError(err);
  }
}

function mapClientError(err: unknown): SlabApiError {
  if (err instanceof ClientError) {
    const status = err.response?.status;
    const messages =
      err.response?.errors?.map((e) => e.message).join("; ") ?? err.message;

    if (status === 401 || status === 403) {
      return new SlabApiError(
        `Slab authentication failed (HTTP ${status}). ` +
          "Check that SLAB_API_TOKEN is valid. Note: Slab uses the raw token, " +
          "no 'Bearer' prefix — the client handles that automatically. " +
          "If the status is 403 with a Cloudflare 1010 page, the User-Agent " +
          "header was rejected (this server sets it correctly by default).",
        "AUTH_FAILED",
        err,
      );
    }

    if (status === 429) {
      return new SlabApiError(
        "Slab rate limit exceeded (1000 cost-units/minute). Wait a moment and retry.",
        "RATE_LIMITED",
        err,
      );
    }

    // updatePostContent is in the schema but is not implemented for API
    // consumers. We don't expose a tool for it, but if a future Slab change
    // makes it work and someone reaches it via raw GraphQL, surface a clear
    // diagnosis.
    if (/Resolver raised an exception/i.test(messages)) {
      return new SlabApiError(
        `Slab returned 'Resolver raised an exception'. The most common cause ` +
          `is calling 'updatePostContent', which is listed in the schema but ` +
          `does not work for API clients. Use 'slab_upsert_post' (which calls ` +
          `the working 'syncPost' mutation) instead. Original message: ${messages}`,
        "RESOLVER_EXCEPTION",
        err,
      );
    }

    return new SlabApiError(
      `Slab API error${status ? ` (HTTP ${status})` : ""}: ${messages}`,
      "GRAPHQL_ERROR",
      err,
    );
  }

  if (err instanceof Error) {
    return new SlabApiError(`Network error contacting Slab: ${err.message}`, "NETWORK_ERROR", err);
  }

  return new SlabApiError("Unknown error contacting Slab", "UNKNOWN", err);
}
