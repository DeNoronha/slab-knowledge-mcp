/**
 * Comment-related tools: list comments on a post, create a new comment.
 *
 * ⚠️ EXPERIMENTAL: these mutations are present in the schema but were not
 * exercised during the SWI Elements.cloud migration that informed this
 * server's design. They might work, or they might not — please open an
 * issue with the exact error if you hit one.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { slabRequest } from "../services/slab-client.js";
import { ok, safe } from "../services/response.js";
import { extractPostId } from "../services/url.js";
import {
  PaginationSchema,
  PostIdOrUrlSchema,
  ResponseFormatSchema,
} from "../schemas/common.js";
import type { SlabComment } from "../types.js";

const COMMENT_FIELDS = `id content insertedAt user { id name email }`;

const Q_LIST_COMMENTS = `
  query ListComments($id: ID!, $first: Int, $after: String) {
    post(id: $id) {
      comments(first: $first, after: $after) {
        edges { node { ${COMMENT_FIELDS} } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
`;

const M_CREATE_COMMENT = `
  mutation CreateComment($postId: ID!, $content: String!) {
    createComment(postId: $postId, content: $content) { ${COMMENT_FIELDS} }
  }
`;

export function registerCommentTools(server: McpServer): void {
  server.registerTool(
    "slab_list_comments",
    {
      title: "List Comments on Post",
      description: `List comments attached to a Slab post.

Args:
  - id_or_url (string): Slab post ID or URL.
  - first (number): Page size, 1–100 (default 20).
  - after (string, optional): Cursor from a previous result.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        id_or_url: PostIdOrUrlSchema,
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
    async ({ id_or_url, first, after, response_format }) =>
      safe(async () => {
        const id = extractPostId(id_or_url);
        const data = await slabRequest<{
          post: {
            comments: {
              edges: { node: SlabComment }[];
              pageInfo: { endCursor: string | null; hasNextPage: boolean };
            };
          } | null;
        }>(Q_LIST_COMMENTS, { id, first, after });

        if (!data.post) return ok(`No post found with id '${id}'.`);

        const comments = data.post.comments.edges.map((e) => e.node);
        const out = {
          post_id: id,
          count: comments.length,
          comments,
          pageInfo: data.post.comments.pageInfo,
        };
        if (response_format === "json")
          return ok(JSON.stringify(out, null, 2), out);

        const lines = [`### Comments on ${id} (${comments.length})`, ""];
        comments.forEach((c, i) => {
          const who = c.user?.name ?? "(unknown)";
          lines.push(`${i + 1}. **${who}** · ${c.insertedAt}\n   ${c.content}`);
        });
        if (data.post.comments.pageInfo.hasNextPage) {
          lines.push(
            "",
            `_More available. after='${data.post.comments.pageInfo.endCursor}'_`,
          );
        }
        return ok(lines.join("\n"), out);
      }),
  );

  server.registerTool(
    "slab_create_comment",
    {
      title: "Add Comment to Post (experimental)",
      description: `Post a comment on an existing Slab post.

⚠️ EXPERIMENTAL: this mutation has not been verified against Slab's
production API. It may fail with INTERNAL_SERVER_ERROR similarly to
'updatePostContent'. If so, please open an issue.

Args:
  - id_or_url (string): Slab post ID or URL.
  - content (string): Comment body (plain text).
  - response_format ('markdown' | 'json'): Output format (default 'markdown').

The comment is attributed to the API token's owner.`,
      inputSchema: {
        id_or_url: PostIdOrUrlSchema,
        content: z.string().min(1).max(10000).describe("Comment body (plain text)."),
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ id_or_url, content, response_format }) =>
      safe(async () => {
        const postId = extractPostId(id_or_url);
        const data = await slabRequest<{ createComment: SlabComment }>(
          M_CREATE_COMMENT,
          { postId, content },
        );
        return response_format === "json"
          ? ok(
              JSON.stringify(data.createComment, null, 2),
              data.createComment as unknown as Record<string, unknown>,
            )
          : ok(
              `Posted comment ${data.createComment.id} on post ${postId}.`,
              data.createComment as unknown as Record<string, unknown>,
            );
      }),
  );
}
