/**
 * Post-related tools.
 *
 * Read tools:
 *   slab_get_post           — fetch by id or URL
 *   slab_search_posts       — free-text search
 *   slab_list_org_posts     — list across the organisation
 *   slab_list_topic_posts   — list within a topic
 *
 * Write tools (see Slab API findings notes for design rationale):
 *   slab_upsert_post        — the working write path (calls syncPost)
 *   slab_archive_post       — archive (calls updatePost archived=true)
 *   slab_unarchive_post     — restore an archived post
 *   slab_set_post_topic     — attach or detach a topic
 *
 * Intentionally NOT exposed:
 *   updatePostContent — listed in the Slab schema but raises
 *   "Resolver raised an exception" for every API client invocation.
 *   See the README and the Slab API findings notes for details.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { slabRequest } from "../services/slab-client.js";
import { deltaToMarkdown } from "../services/delta.js";
import { extractPostId } from "../services/url.js";
import { ok, safe } from "../services/response.js";
import {
  PaginationSchema,
  PostIdOrUrlSchema,
  ResponseFormatSchema,
  TopicIdSchema,
} from "../schemas/common.js";
import type { SlabPost } from "../types.js";

/* -------------------------------------------------------------------------- */
/*  GraphQL                                                                    */
/* -------------------------------------------------------------------------- */

const POST_FIELDS = `
  id
  title
  content
  insertedAt
  updatedAt
  archivedAt
  owner { id name email }
  topics { id name }
`;

const Q_GET_POST = `
  query GetPost($id: ID!) {
    post(id: $id) { ${POST_FIELDS} }
  }
`;

const Q_SEARCH = `
  query Search($query: String!, $first: Int, $after: String) {
    search(query: $query, types: [POST], first: $first, after: $after) {
      edges {
        node {
          ... on PostSearchResult {
            post { ${POST_FIELDS} }
            highlight
          }
        }
      }
      pageInfo { endCursor hasNextPage }
    }
  }
`;

const Q_ORG_POSTS = `
  query OrgPosts($first: Int, $after: String) {
    organization {
      posts(first: $first, after: $after) {
        edges { node { ${POST_FIELDS} } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
`;

const Q_TOPIC_POSTS = `
  query TopicPosts($id: ID!, $first: Int, $after: String) {
    topic(id: $id) {
      posts(first: $first, after: $after) {
        edges { node { ${POST_FIELDS} } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
`;

/**
 * The working write path. Idempotent on externalId — same externalId always
 * resolves to the same Slab post id, content gets refreshed in place.
 *
 * Note: editUrl is REQUIRED. Slab returns EDIT_URL_MISSING if it's omitted.
 */
const M_SYNC_POST = `
  mutation Sync(
    $content: String!,
    $externalId: ID!,
    $format: PostContentFormat!,
    $editUrl: String,
    $readUrl: String
  ) {
    syncPost(
      content: $content,
      externalId: $externalId,
      format: $format,
      editUrl: $editUrl,
      readUrl: $readUrl
    ) { ${POST_FIELDS} }
  }
`;

const M_UPDATE_POST = `
  mutation UpdateMeta(
    $id: ID!,
    $archived: Boolean,
    $published: Boolean,
    $ownerId: ID,
    $bannerUrl: String,
    $linkAccess: PostLinkAccess
  ) {
    updatePost(
      id: $id,
      archived: $archived,
      published: $published,
      ownerId: $ownerId,
      bannerUrl: $bannerUrl,
      linkAccess: $linkAccess
    ) { id title archivedAt }
  }
`;

const M_ADD_TOPIC = `
  mutation AddTopic($postId: ID!, $topicId: ID!) {
    addTopicToPost(postId: $postId, topicId: $topicId) { id }
  }
`;

const M_REMOVE_TOPIC = `
  mutation RemoveTopic($postId: ID!, $topicId: ID!) {
    removeTopicFromPost(postId: $postId, topicId: $topicId) { id }
  }
`;

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function postSummary(p: SlabPost): Record<string, unknown> {
  return {
    id: p.id,
    title: p.title,
    updatedAt: p.updatedAt,
    insertedAt: p.insertedAt,
    archivedAt: p.archivedAt ?? null,
    archived: !!p.archivedAt,
    owner: p.owner ? { id: p.owner.id, name: p.owner.name } : null,
    topics: (p.topics ?? []).map((t) => ({ id: t.id, name: t.name })),
  };
}

function fullPost(p: SlabPost): Record<string, unknown> {
  return {
    ...postSummary(p),
    content_markdown: deltaToMarkdown(p.content ?? null),
  };
}

function renderPostMarkdown(p: SlabPost): string {
  const archivedMark = p.archivedAt ? " · **archived**" : "";
  const meta = [
    `# ${p.title}`,
    "",
    `_id: \`${p.id}\` · updated: ${p.updatedAt ?? "?"}` +
      archivedMark +
      (p.owner ? ` · owner: ${p.owner.name}` : "") +
      (p.topics?.length ? ` · topics: ${p.topics.map((t) => t.name).join(", ")}` : "") +
      "_",
    "",
    deltaToMarkdown(p.content ?? null),
  ];
  return meta.join("\n");
}

function renderListMarkdown(
  heading: string,
  posts: SlabPost[],
  pageInfo: { endCursor: string | null; hasNextPage: boolean },
): string {
  const lines: string[] = [`### ${heading} (${posts.length})`, ""];
  posts.forEach((p, i) => {
    const flag = p.archivedAt ? " _(archived)_" : "";
    lines.push(`${i + 1}. **${p.title}** — \`${p.id}\`${flag} · ${p.updatedAt ?? ""}`);
  });
  if (pageInfo.hasNextPage) {
    lines.push("", `_More available. after='${pageInfo.endCursor}'_`);
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/*  Tool registration                                                          */
/* -------------------------------------------------------------------------- */

export function registerPostTools(server: McpServer): void {
  /* ---- get_post -------------------------------------------------------- */

  server.registerTool(
    "slab_get_post",
    {
      title: "Get Slab Post",
      description: `Fetch a single Slab post by ID or URL.

Args:
  - id_or_url (string): Slab post ID or full URL.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').

Returns the post's title, metadata (owner, topics, timestamps, archivedAt)
and content rendered from Quill ops to markdown for readability.`,
      inputSchema: {
        id_or_url: PostIdOrUrlSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ id_or_url, response_format }) =>
      safe(async () => {
        const id = extractPostId(id_or_url);
        const data = await slabRequest<{ post: SlabPost | null }>(Q_GET_POST, { id });
        if (!data.post) return ok(`No post found with id '${id}'.`);
        const out = fullPost(data.post);
        return response_format === "json"
          ? ok(JSON.stringify(out, null, 2), out)
          : ok(renderPostMarkdown(data.post), out);
      }),
  );

  /* ---- search_posts ---------------------------------------------------- */

  server.registerTool(
    "slab_search_posts",
    {
      title: "Search Slab Posts",
      description: `Search Slab posts by free-text query.

Args:
  - query (string): Search string. Supports the same operators as the Slab UI.
  - first (number): Page size, 1–100 (default 20).
  - after (string, optional): Cursor from a previous result's pageInfo.endCursor.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        query: z.string().min(1).describe("Search query"),
        ...PaginationSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ query, first, after, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{
          search: {
            edges: { node: { post: SlabPost; highlight?: string } }[];
            pageInfo: { endCursor: string | null; hasNextPage: boolean };
          };
        }>(Q_SEARCH, { query, first, after });

        const results = data.search.edges.map((e) => e.node).filter((n) => !!n?.post);
        const out = {
          query,
          count: results.length,
          results: results.map((r) => ({
            ...postSummary(r.post),
            highlight: r.highlight ?? null,
          })),
          pageInfo: data.search.pageInfo,
        };

        if (response_format === "json") return ok(JSON.stringify(out, null, 2), out);

        const lines = [`Found ${results.length} post(s) matching "${query}":`, ""];
        results.forEach((r, i) => {
          lines.push(`${i + 1}. **${r.post.title}** — \`${r.post.id}\``);
          if (r.highlight) lines.push(`   _${r.highlight}_`);
        });
        if (data.search.pageInfo.hasNextPage) {
          lines.push("", `_More available. after='${data.search.pageInfo.endCursor}'_`);
        }
        return ok(lines.join("\n"), out);
      }),
  );

  /* ---- list_org_posts -------------------------------------------------- */

  server.registerTool(
    "slab_list_org_posts",
    {
      title: "List Organisation Posts",
      description: `List all posts in the organisation, paginated.

Args:
  - first (number): Page size, 1–100 (default 20).
  - after (string, optional): Cursor from a previous result.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        ...PaginationSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ first, after, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{
          organization: {
            posts: {
              edges: { node: SlabPost }[];
              pageInfo: { endCursor: string | null; hasNextPage: boolean };
            };
          };
        }>(Q_ORG_POSTS, { first, after });

        const posts = data.organization.posts.edges.map((e) => e.node);
        const out = {
          count: posts.length,
          posts: posts.map(postSummary),
          pageInfo: data.organization.posts.pageInfo,
        };
        return response_format === "json"
          ? ok(JSON.stringify(out, null, 2), out)
          : ok(
              renderListMarkdown("Organisation posts", posts, data.organization.posts.pageInfo),
              out,
            );
      }),
  );

  /* ---- list_topic_posts ------------------------------------------------ */

  server.registerTool(
    "slab_list_topic_posts",
    {
      title: "List Posts in Topic",
      description: `List posts within a specific Slab topic.

Args:
  - topic_id (string): Slab topic ID.
  - first (number): Page size, 1–100 (default 20).
  - after (string, optional): Cursor from a previous result.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        topic_id: TopicIdSchema,
        ...PaginationSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ topic_id, first, after, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{
          topic: {
            posts: {
              edges: { node: SlabPost }[];
              pageInfo: { endCursor: string | null; hasNextPage: boolean };
            };
          } | null;
        }>(Q_TOPIC_POSTS, { id: topic_id, first, after });

        if (!data.topic) return ok(`No topic found with id '${topic_id}'.`);

        const posts = data.topic.posts.edges.map((e) => e.node);
        const out = {
          topic_id,
          count: posts.length,
          posts: posts.map(postSummary),
          pageInfo: data.topic.posts.pageInfo,
        };
        return response_format === "json"
          ? ok(JSON.stringify(out, null, 2), out)
          : ok(renderListMarkdown(`Posts in topic ${topic_id}`, posts, data.topic.posts.pageInfo), out);
      }),
  );

  /* ---- upsert_post (the actual write path) ----------------------------- */

  server.registerTool(
    "slab_upsert_post",
    {
      title: "Upsert Slab Post (create or update)",
      description: `Create or update a Slab post via the syncPost mutation.

This is the ONLY working write path for Slab content. The schema lists an
'updatePostContent' mutation but it raises 'Resolver raised an exception'
for every API client call — this server intentionally does not expose it.

Args:
  - external_id (string): Stable external identifier you choose. Calling
    this tool again with the same external_id updates the existing post in
    place — same Slab post id, refreshed content. This is true UPSERT.
  - content (string): Post body. Slab parses it server-side and converts to
    its internal Quill Delta. Markdown supports headings, bold/italic,
    inline code, fenced code blocks, links, ordered/unordered lists,
    blockquotes, '---' dividers, and tables (rendered as Slab table embeds).
  - format ('MARKDOWN' | 'HTML', default 'MARKDOWN'): How to interpret content.
  - edit_url (string): URL where the source-of-truth document can be edited.
    REQUIRED — Slab rejects the call with EDIT_URL_MISSING if absent.
  - read_url (string, optional): URL where readers can view the source.
  - topic_id (string, optional): If supplied, attach the post to this topic
    after the upsert (syncPost itself does not take a topic argument).
  - response_format ('markdown' | 'json'): Output format (default 'markdown').

To migrate a UI-created post (which has no external_id and therefore can't
be reached by this tool): upsert a new post with a fresh external_id, then
use slab_archive_post on the legacy post.`,
      inputSchema: {
        external_id: z
          .string()
          .min(1)
          .max(200)
          .describe(
            "Stable external identifier. Same external_id → same post id forever.",
          ),
        content: z.string().describe("Post body (markdown or HTML)."),
        format: z
          .enum(["MARKDOWN", "HTML"])
          .default("MARKDOWN")
          .describe("How Slab should interpret 'content'. Default MARKDOWN."),
        edit_url: z
          .string()
          .url()
          .describe(
            "URL where the source document can be edited. REQUIRED by Slab.",
          ),
        read_url: z
          .string()
          .url()
          .optional()
          .describe("Optional URL where readers can view the source."),
        topic_id: z
          .string()
          .optional()
          .describe(
            "Optional topic ID. If present, the post is attached to this topic after upsert.",
          ),
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true, // overwrites the post body on subsequent calls
        idempotentHint: true, // same input → same final state
        openWorldHint: true,
      },
    },
    async ({ external_id, content, format, edit_url, read_url, topic_id, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{ syncPost: SlabPost }>(M_SYNC_POST, {
          content,
          externalId: external_id,
          format,
          editUrl: edit_url,
          readUrl: read_url ?? null,
        });

        if (topic_id) {
          await slabRequest(M_ADD_TOPIC, {
            postId: data.syncPost.id,
            topicId: topic_id,
          });
        }

        const out = fullPost(data.syncPost);
        const summary =
          `Upserted post **${data.syncPost.title}** (id: ${data.syncPost.id}, externalId: ${external_id}).` +
          (topic_id ? ` Attached to topic ${topic_id}.` : "");
        return response_format === "json"
          ? ok(JSON.stringify(out, null, 2), out)
          : ok(summary, out);
      }),
  );

  /* ---- archive_post ---------------------------------------------------- */

  server.registerTool(
    "slab_archive_post",
    {
      title: "Archive Slab Post",
      description: `Archive a Slab post (sets archivedAt; reversible via slab_unarchive_post).

Args:
  - id_or_url (string): Slab post ID or URL.

Archived posts are hidden from search and topic listings but the data is
preserved. Use this for migrating legacy UI-created posts after creating
a synced replacement with slab_upsert_post.`,
      inputSchema: { id_or_url: PostIdOrUrlSchema },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ id_or_url }) =>
      safe(async () => {
        const id = extractPostId(id_or_url);
        const data = await slabRequest<{
          updatePost: { id: string; title: string; archivedAt: string | null };
        }>(M_UPDATE_POST, { id, archived: true });
        return ok(
          `Archived post **${data.updatePost.title}** (id: ${data.updatePost.id}) at ${data.updatePost.archivedAt ?? "(now)"}.`,
          data.updatePost,
        );
      }),
  );

  /* ---- unarchive_post -------------------------------------------------- */

  server.registerTool(
    "slab_unarchive_post",
    {
      title: "Unarchive Slab Post",
      description: `Restore a previously archived Slab post.

Args:
  - id_or_url (string): Slab post ID or URL.`,
      inputSchema: { id_or_url: PostIdOrUrlSchema },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ id_or_url }) =>
      safe(async () => {
        const id = extractPostId(id_or_url);
        const data = await slabRequest<{
          updatePost: { id: string; title: string; archivedAt: string | null };
        }>(M_UPDATE_POST, { id, archived: false });
        return ok(
          `Restored post **${data.updatePost.title}** (id: ${data.updatePost.id}).`,
          data.updatePost,
        );
      }),
  );

  /* ---- set_post_topic -------------------------------------------------- */

  server.registerTool(
    "slab_set_post_topic",
    {
      title: "Attach or Detach a Topic",
      description: `Attach a post to a topic, or detach it.

Args:
  - id_or_url (string): Slab post ID or URL.
  - topic_id (string): Slab topic ID.
  - attach (boolean, default true): true to attach, false to detach.

A post can belong to multiple topics. Detaching does not delete the post.`,
      inputSchema: {
        id_or_url: PostIdOrUrlSchema,
        topic_id: TopicIdSchema,
        attach: z
          .boolean()
          .default(true)
          .describe("true to attach, false to detach"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ id_or_url, topic_id, attach }) =>
      safe(async () => {
        const postId = extractPostId(id_or_url);
        const mutation = attach ? M_ADD_TOPIC : M_REMOVE_TOPIC;
        await slabRequest<{ addTopicToPost?: unknown; removeTopicFromPost?: unknown }>(
          mutation,
          { postId, topicId: topic_id },
        );
        const verb = attach ? "Attached" : "Detached";
        const prep = attach ? "to" : "from";
        return ok(`${verb} post ${postId} ${prep} topic ${topic_id}.`, {
          postId,
          topicId: topic_id,
          attached: attach,
        });
      }),
  );
}
