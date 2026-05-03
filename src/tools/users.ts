/**
 * User-related tools: get, list, me.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { slabRequest } from "../services/slab-client.js";
import { ok, safe } from "../services/response.js";
import {
  PaginationSchema,
  ResponseFormatSchema,
  UserIdSchema,
} from "../schemas/common.js";
import type { SlabUser } from "../types.js";

const USER_FIELDS = `id name email`;

const Q_GET_USER = `
  query GetUser($id: ID!) {
    user(id: $id) { ${USER_FIELDS} }
  }
`;

const Q_LIST_USERS = `
  query ListUsers($first: Int, $after: String) {
    organization {
      users(first: $first, after: $after) {
        edges { node { ${USER_FIELDS} } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
`;

const Q_ME = `query Me { currentUser { ${USER_FIELDS} } }`;

export function registerUserTools(server: McpServer): void {
  server.registerTool(
    "slab_get_user",
    {
      title: "Get Slab User",
      description: `Fetch a single user by ID.

Args:
  - user_id (string): Slab user ID.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        user_id: UserIdSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ user_id, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{ user: SlabUser | null }>(Q_GET_USER, {
          id: user_id,
        });
        if (!data.user) return ok(`No user found with id '${user_id}'.`);
        return response_format === "json"
          ? ok(JSON.stringify(data.user, null, 2), data.user as unknown as Record<string, unknown>)
          : ok(`**${data.user.name}** — ${data.user.email ?? "(no email)"} · \`${data.user.id}\``,
              data.user as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    "slab_list_users",
    {
      title: "List Slab Users",
      description: `List users in the Slab organisation, paginated.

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
            users: {
              edges: { node: SlabUser }[];
              pageInfo: { endCursor: string | null; hasNextPage: boolean };
            };
          };
        }>(Q_LIST_USERS, { first, after });

        const users = data.organization.users.edges.map((e) => e.node);
        const out = {
          count: users.length,
          users,
          pageInfo: data.organization.users.pageInfo,
        };
        if (response_format === "json")
          return ok(JSON.stringify(out, null, 2), out);

        const lines = [`### Users (${users.length})`, ""];
        users.forEach((u, i) =>
          lines.push(
            `${i + 1}. **${u.name}** — ${u.email ?? "(no email)"} · \`${u.id}\``,
          ),
        );
        if (data.organization.users.pageInfo.hasNextPage) {
          lines.push(
            "",
            `_More available. after='${data.organization.users.pageInfo.endCursor}'_`,
          );
        }
        return ok(lines.join("\n"), out);
      }),
  );

  server.registerTool(
    "slab_get_me",
    {
      title: "Get Authenticated User",
      description: `Return the user the current SLAB_API_TOKEN belongs to.

Args:
  - response_format ('markdown' | 'json'): Output format (default 'markdown').

Useful for confirming auth is working and seeing whose name will be
attributed to writes.`,
      inputSchema: {
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ response_format }) =>
      safe(async () => {
        const data = await slabRequest<{ currentUser: SlabUser | null }>(Q_ME);
        if (!data.currentUser) return ok("No authenticated user.");
        return response_format === "json"
          ? ok(JSON.stringify(data.currentUser, null, 2),
              data.currentUser as unknown as Record<string, unknown>)
          : ok(`Authenticated as **${data.currentUser.name}** (${data.currentUser.email ?? "no email"}).`,
              data.currentUser as unknown as Record<string, unknown>);
      }),
  );
}
