/**
 * TypeScript type definitions for Slab entities.
 *
 * These mirror the relevant subset of the Slab GraphQL schema. Notable
 * gotchas codified here:
 *   - Post.archivedAt is a nullable timestamp; there is no `archived` boolean.
 *   - Post.content is a JSON-encoded array of Quill ops (no `{ops:...}` envelope).
 */

export interface SlabUser {
  id: string;
  name: string;
  email?: string | null;
}

export interface SlabTopic {
  id: string;
  name: string;
  description?: string | null;
}

export interface SlabPost {
  id: string;
  title: string;
  /** JSON-encoded array of Quill ops, NOT an `{ops:[]}` envelope. */
  content?: string | null;
  insertedAt?: string;
  updatedAt?: string;
  /** Non-null timestamp means the post is archived. There is no boolean. */
  archivedAt?: string | null;
  owner?: SlabUser | null;
  topics?: SlabTopic[];
}

export interface SlabComment {
  id: string;
  content: string;
  insertedAt: string;
  user?: SlabUser | null;
}

/** Raised by the GraphQL client wrapper for any API-level failure. */
export class SlabApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "SlabApiError";
  }
}
