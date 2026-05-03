/**
 * Topic-related tools: get, list, create.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { slabRequest } from "../services/slab-client.js";
import { ok, safe } from "../services/response.js";
import {
  PaginationSchema,
  ResponseFormatSchema,
  TopicIdSchema,
} from "../schemas/common.js";
import type { SlabTopic } from "../types.js";

const TOPIC_FIELDS = `id name description`;

const Q_GET_TOPIC = `
  query GetTopic($id: ID!) {
    topic(id: $id) { ${TOPIC_FIELDS} }
  }
`;

const Q_LIST_TOPICS = `
  query ListTopics($first: Int, $after: String) {
    organization {
      topics(first: $first, after: $after) {
        edges { node { ${TOPIC_FIELDS} } }
        pageInfo { endCursor hasNextPage }
      }
    }
  }
`;

const M_CREATE_TOPIC = `
  mutation CreateTopic($name: String!, $description: String) {
    createTopic(name: $name, description: $description) { ${TOPIC_FIELDS} }
  }
`;

export function registerTopicTools(server: McpServer): void {
  server.registerTool(
    "slab_get_topic",
    {
      title: "Get Slab Topic",
      description: `Fetch a single topic by ID.

Args:
  - topic_id (string): Slab topic ID.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        topic_id: TopicIdSchema,
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async ({ topic_id, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{ topic: SlabTopic | null }>(
          Q_GET_TOPIC,
          { id: topic_id },
        );
        if (!data.topic) return ok(`No topic found with id '${topic_id}'.`);
        return response_format === "json"
          ? ok(JSON.stringify(data.topic, null, 2), data.topic as unknown as Record<string, unknown>)
          : ok(`# ${data.topic.name}\n\n${data.topic.description ?? "_(no description)_"}`,
              data.topic as unknown as Record<string, unknown>);
      }),
  );

  server.registerTool(
    "slab_list_topics",
    {
      title: "List Slab Topics",
      description: `List all topics in the organisation, paginated.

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
            topics: {
              edges: { node: SlabTopic }[];
              pageInfo: { endCursor: string | null; hasNextPage: boolean };
            };
          };
        }>(Q_LIST_TOPICS, { first, after });

        const topics = data.organization.topics.edges.map((e) => e.node);
        const out = {
          count: topics.length,
          topics,
          pageInfo: data.organization.topics.pageInfo,
        };
        if (response_format === "json")
          return ok(JSON.stringify(out, null, 2), out);

        const lines = [`### Topics (${topics.length})`, ""];
        topics.forEach((t, i) =>
          lines.push(`${i + 1}. **${t.name}** — \`${t.id}\``),
        );
        if (data.organization.topics.pageInfo.hasNextPage) {
          lines.push(
            "",
            `_More available. after='${data.organization.topics.pageInfo.endCursor}'_`,
          );
        }
        return ok(lines.join("\n"), out);
      }),
  );

  server.registerTool(
    "slab_create_topic",
    {
      title: "Create Slab Topic (experimental)",
      description: `Create a new topic in the Slab organisation.

⚠️ EXPERIMENTAL: this mutation has not been verified against Slab's
schema in the same depth as the post mutations. If you get a "Cannot query
field 'createTopic'" error, please open an issue with the exact response.

Args:
  - name (string): Topic name.
  - description (string, optional): Topic description.
  - response_format ('markdown' | 'json'): Output format (default 'markdown').`,
      inputSchema: {
        name: z.string().min(1).max(200).describe("Topic name"),
        description: z
          .string()
          .max(2000)
          .optional()
          .describe("Optional topic description"),
        response_format: ResponseFormatSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async ({ name, description, response_format }) =>
      safe(async () => {
        const data = await slabRequest<{ createTopic: SlabTopic }>(
          M_CREATE_TOPIC,
          { name, description: description ?? null },
        );
        return response_format === "json"
          ? ok(
              JSON.stringify(data.createTopic, null, 2),
              data.createTopic as unknown as Record<string, unknown>,
            )
          : ok(
              `Created topic **${data.createTopic.name}** (id: ${data.createTopic.id}).`,
              data.createTopic as unknown as Record<string, unknown>,
            );
      }),
  );
}
