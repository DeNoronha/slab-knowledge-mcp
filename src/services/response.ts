/**
 * Helpers for building consistent MCP tool responses.
 *
 * Centralising this avoids the most common DRY violations in MCP servers:
 *   - duplicated try/catch blocks
 *   - inconsistent error message phrasing
 *   - tools that exceed the character limit and break the LLM's context
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CHARACTER_LIMIT } from "../constants.js";
import { SlabApiError } from "../types.js";

/** What every tool handler must return. Aliased from the MCP SDK. */
export type ToolResult = CallToolResult;

/** Build a successful tool result with both text and structured content. */
export function ok(
  text: string,
  structured?: Record<string, unknown>,
): ToolResult {
  return {
    content: [{ type: "text", text: truncate(text) }],
    ...(structured ? { structuredContent: structured } : {}),
  };
}

/** Build an error tool result the LLM can react to. */
export function err(message: string): ToolResult {
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true,
  };
}

/** Wrap a tool handler so all known error types map to clear messages. */
export async function safe<T>(fn: () => Promise<T>): Promise<T | ToolResult> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof SlabApiError) {
      return err(e.message);
    }
    if (e instanceof Error) {
      return err(`Unexpected error: ${e.message}`);
    }
    return err("Unexpected error of unknown type");
  }
}

function truncate(text: string): string {
  if (text.length <= CHARACTER_LIMIT) return text;
  return (
    text.slice(0, CHARACTER_LIMIT) +
    `\n\n…[truncated; response exceeded ${CHARACTER_LIMIT} characters. Use pagination or a more specific query.]`
  );
}
