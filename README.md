# slab-knowledge-mcp

[![License: EUPL-1.2](https://img.shields.io/badge/License-EUPL--1.2-blue.svg)](https://eupl.eu/1.2/en/)

**An MCP server for [Slab](https://slab.com) knowledge bases.** Built around what *actually works* in the Slab GraphQL API, not what the schema *advertises*.

## Why this exists

The Slab GraphQL schema lists a `updatePostContent(id, delta)` mutation. **It is broken for API clients** — every call (any post, any payload, even an empty Delta) returns:

```
INTERNAL_SERVER_ERROR: Resolver raised an exception
```

This breaks every MCP wrapper that exposes "update post content" as a tool. The fix isn't a better Delta payload; it's a different mutation entirely.

This server exposes `syncPost` — Slab's idempotent UPSERT mutation — as the canonical write path. It accepts markdown directly, server-side converts to Quill, and is keyed on a stable `external_id` you choose. It works.

## Features

- **Read** — `slab_get_post`, `slab_search_posts`, `slab_list_org_posts`, `slab_list_topic_posts`
- **Write** — `slab_upsert_post` (the working mutation), `slab_archive_post`, `slab_unarchive_post`, `slab_set_post_topic`
- **Topics** — `slab_get_topic`, `slab_list_topics`, `slab_create_topic` *(experimental)*
- **Users** — `slab_get_user`, `slab_list_users`, `slab_get_me`
- **Comments** — `slab_list_comments`, `slab_create_comment` *(experimental)*

Read tools render Slab's stored Quill ops as markdown for human/LLM consumption. Write tools accept markdown directly — no client-side Delta conversion needed.

## Installation

```bash
git clone https://github.com/DeNoronha/slab-knowledge-mcp.git
cd slab-knowledge-mcp
npm install
npm run build
```

## Configuration

### 1. Get a Slab API token

In Slab go to **admin → API tokens**, generate a token, and copy it.

### 2. Configure your MCP client

For Claude Desktop, add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "slab-knowledge": {
      "command": "node",
      "args": ["/absolute/path/to/slab-knowledge-mcp/dist/index.js"],
      "env": {
        "SLAB_API_TOKEN": "your-token-here"
      }
    }
  }
}
```

Restart Claude Desktop. The tools appear with the `slab_` prefix.

## Usage

### Reading

> *"Read the post at https://acme.slab.com/posts/runbooks-abc123."*

> *"Search Slab for posts about onboarding."*

> *"List all posts in the Engineering topic."*

### Writing — the upsert pattern

`slab_upsert_post` is keyed on an **external_id** you choose. Calling it twice with the same `external_id` updates the same Slab post in place.

> *"Upsert a Slab post with external_id `it-runbook-onboarding`, edit_url `https://github.com/acme/runbooks/blob/main/onboarding.md`, and this content: …"*

The next day, after editing the markdown locally:

> *"Upsert the same external_id again — refresh the content from this updated markdown."*

Same Slab post id, refreshed body, refreshed `updatedAt`. No duplication.

### Migrating UI-created posts

Posts created in the Slab UI have **no `external_id`** and therefore can't be reached by `slab_upsert_post` directly. The migration path:

1. **Create** a synced replacement: `slab_upsert_post` with a new `external_id` and the desired content.
2. **Archive** the legacy post: `slab_archive_post` with the old post's id or URL.
3. **Update links** elsewhere to point at the new post.

That's the same pattern used to migrate 115 work-instruction posts during the SWI Elements.cloud rollout.

## Tools

### Posts

| Tool | Description |
|---|---|
| `slab_get_post` | Fetch a single post by ID or URL |
| `slab_search_posts` | Search posts by free-text query |
| `slab_list_org_posts` | List all posts in the organisation |
| `slab_list_topic_posts` | List posts within a topic |
| `slab_upsert_post` | **The working write path.** Create or update via `syncPost` |
| `slab_archive_post` | Archive a post (sets `archivedAt`) |
| `slab_unarchive_post` | Restore an archived post |
| `slab_set_post_topic` | Attach or detach a topic |

### Topics

| Tool | Description |
|---|---|
| `slab_get_topic` | Fetch a topic by ID |
| `slab_list_topics` | List all topics |
| `slab_create_topic` | Create a topic *(experimental — schema unverified)* |

### Users

| Tool | Description |
|---|---|
| `slab_get_user` | Fetch a user by ID |
| `slab_list_users` | List users in the organisation |
| `slab_get_me` | Show the user the API token belongs to |

### Comments

| Tool | Description |
|---|---|
| `slab_list_comments` | List comments on a post |
| `slab_create_comment` | Add a comment *(experimental — schema unverified)* |

## Slab API cheat sheet

The lessons that informed this server's design, condensed:

- **Auth header is `Authorization: <token>`** — no `Bearer` prefix. (This server handles it.)
- **Set a User-Agent.** Slab is fronted by Cloudflare, which blocks default Node/urllib UAs with a 1010 error. (This server handles it.)
- **Writes go through `syncPost` with `externalId`.** It's an UPSERT keyed on externalId.
- **Markdown is supported natively.** Pass it as a string with `format: MARKDOWN`. No client-side Quill converter needed; Slab even renders markdown tables as table embeds.
- **`updatePostContent` exists in the schema but is dead.** Do not expose it.
- **Legacy UI-created posts can't be edited via API** — they have no `externalId`. Create a synced replacement and archive the old one.
- **Topics are assigned via `addTopicToPost` after the upsert** — `syncPost` doesn't take a topic argument.
- **`Post.content` is a JSON-encoded *array* of Quill ops**, not a `{ ops: [...] }` envelope. The renderer in this server handles either.
- **`Post.archivedAt` is a nullable timestamp**, there is no `archived` boolean. Test with `archivedAt != null`.
- **Rate limit:** 1000 cost-units/minute. Most queries cost 1–3. Comfortable for batches of 100+ posts at ~0.3s spacing.

## Development

```bash
npm install
npm run build       # compile TypeScript to dist/
npm run dev         # watch mode
npm run inspect     # launch the MCP Inspector against the built server
npm start           # run the built server
```

## Compared to alternatives

- **[russwyte/slabby](https://github.com/russwyte/slabby)** — focused on read + update via `updatePostContent`. The update path hits the broken-upstream resolver, returning `Argument delta has invalid value` / `Resolver raised an exception`. This server avoids that path entirely by using `syncPost`.

## Acknowledgements

The findings that shaped this server came out of the SWI Elements.cloud migration (May 2026), where 115 work-instruction posts were bulk-loaded into Slab. The "syncPost is the working path, updatePostContent is dead" conclusion was earned the hard way.

## License

[EUPL-1.2](https://eupl.eu/1.2/en/) — the European Union Public Licence. See [LICENSE](LICENSE).

The EUPL is a copyleft licence written by the European Commission, OSI-approved, and compatible with GPL-2.0/3.0, AGPL-3.0, LGPL-2.1/3.0, MPL-2.0, EPL-1.0 and other reciprocal licences listed in its appendix — so derivative works can be combined with code from those ecosystems.
