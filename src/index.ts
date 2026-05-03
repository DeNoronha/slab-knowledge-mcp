#!/usr/bin/env node
/**
 * slab-knowledge-mcp — MCP server for Slab knowledge bases.
 *
 * Copyright 2026 Ramon de Noronha
 * Licensed under the EUPL, Version 1.2 only. See LICENSE in the repository root.
 *
 * Transport: stdio (subprocess of the MCP client, e.g. Claude Desktop).
 *
 * Configuration via environment variables:
 *   SLAB_API_TOKEN  (required) — bearer token from Slab → Settings → API
 *   SLAB_TEAM       (optional, informational) — your team subdomain
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { SERVER_NAME, SERVER_VERSION } from "./constants.js";
import { registerPostTools } from "./tools/posts.js";
import { registerTopicTools } from "./tools/topics.js";
import { registerUserTools } from "./tools/users.js";
import { registerCommentTools } from "./tools/comments.js";

async function main(): Promise<void> {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerPostTools(server);
  registerTopicTools(server);
  registerUserTools(server);
  registerCommentTools(server);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Don't write to stdout — that channel belongs to the MCP transport.
  // Diagnostic output goes to stderr.
  console.error(`${SERVER_NAME} v${SERVER_VERSION} running on stdio`);
}

main().catch((err: unknown) => {
  console.error("Fatal error starting MCP server:", err);
  process.exit(1);
});
