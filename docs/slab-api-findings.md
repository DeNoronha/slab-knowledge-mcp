# Slab GraphQL API — findings & correct usage

Reference notes from the SWI Elements.cloud migration (May 2026), where we needed to bulk-write 115 work-instruction posts to Slab. Captures what works, what doesn't, and the design decisions that fall out of those constraints. Intended as input for a Slab-knowledge MCP server.

## TL;DR

- **`updatePostContent(id, delta: Json!)`** — listed in the schema but **does not work** for API clients. Always returns `INTERNAL_SERVER_ERROR / "Resolver raised an exception"`, even on a no-op delta or on the post's own current content. Likely a collaborative-editor-only path that needs an OT (operational transform) session the public API doesn't expose.
- **`syncPost(content, externalId, format, editUrl, readUrl)`** — **the working write path.** Accepts `MARKDOWN` or `HTML` directly, server-side converts to Quill Delta. Idempotent on `externalId`: same externalId → same post ID forever (UPSERT semantics).
- **Existing UI-created posts have no `externalId`** and therefore can't be reached by `syncPost`. Practical migration path: create a new synced post with your externalId, then archive the old post via `updatePost(id, archived: true)`.
- The MCP server `slab__update_post` wrapper that ships in some configs sends `delta: {"ops": [...]}` and gets `Argument "delta" has invalid value $delta. In field "ops": Unknown field`. Slab's `Json` scalar isn't validating field names — it's `updatePostContent` itself that rejects every input. Fixing the wrapper to pass `[...ops]` instead of `{ops:[...]}` doesn't help; the resolver still fails server-side.

## Endpoint and auth

```
POST https://api.slab.com/v1/graphql
Content-Type: application/json
Authorization: <raw-token>          # NO "Bearer " prefix
User-Agent: <something non-default> # default urllib UA gets Cloudflare 1010
```

Cloudflare drops requests with no User-Agent or with the urllib default. Set any descriptive UA string and the 403 / `error code: 1010` goes away.

Token rate limit: **1000 cost-units / minute**, returned in `extensions.rateLimit`. Most queries cost 1–3. Comfortable for batches of 100+ posts at ~0.3 s spacing.

## What's in the schema

Mutation surface relevant to posts (from introspection):

```
addTopicToPost(postId: ID!, topicId: ID!)
removeTopicFromPost(postId: ID!, topicId: ID!)

createPost(templateId: ID, title: String, topicId: ID)        # creates empty
deletePost(id: ID)                                            # destructive
updatePost(id: ID!, archived: Boolean, bannerUrl: String,
           linkAccess: PostLinkAccess, ownerId: ID,
           published: Boolean)                                # metadata only
updatePostContent(id: ID!, delta: Json!)                      # BROKEN, see above

syncPost(content: String!, externalId: ID!,
         format: PostContentFormat!,                          # MARKDOWN | HTML
         editUrl: String, readUrl: String)                    # this is the one
```

Important `Post` fields: `id`, `title`, `content` (raw Quill JSON array, *not* `{ops:[]}`), `updatedAt`, `archivedAt` (no `archived` boolean — the field is `archivedAt`, set non-null to indicate archived).

## What we tried that didn't work

| Attempt | Result |
|---|---|
| `updatePostContent` with `delta = {ops:[…]}` (string-encoded) | `In field "ops": Unknown field` |
| `updatePostContent` with `delta = […ops]` (string-encoded) | `Resolver raised an exception` (INTERNAL_SERVER_ERROR) |
| `updatePostContent` with `delta = […ops]` (native JSON variable) | `In field "insert": Unknown field` repeatedly — `Json` scalar pattern-matches against an unknown shape |
| `updatePostContent` with `[]` (empty), `[{"retain":1}]`, `[{"delete":N},{"insert":"…"}]` | Always `Resolver raised an exception` |
| `updatePostContent` on a post we just created via `syncPost` | Same error — it's the mutation, not the post |
| `syncPost` without `editUrl` | `EDIT_URL_MISSING` |

Conclusion: don't waste time on `updatePostContent`. Treat it as not-implemented for API consumers.

## The working pattern

### Single write

```python
import json, urllib.request

ENDPOINT = "https://api.slab.com/v1/graphql"
TOKEN = "..."  # from Slab admin → API tokens

def gql(query, variables):
    body = json.dumps({"query": query, "variables": variables}).encode()
    req = urllib.request.Request(
        ENDPOINT, data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": TOKEN,
            "User-Agent": "your-app/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())

SYNC = """
mutation Sync($content: String!, $externalId: ID!, $format: PostContentFormat!,
              $editUrl: String, $readUrl: String) {
  syncPost(content: $content, externalId: $externalId, format: $format,
           editUrl: $editUrl, readUrl: $readUrl) {
    id title updatedAt
  }
}
"""

result = gql(SYNC, {
    "content":    "# Hello\n\nMarkdown body with **bold** and [link](https://example.com).",
    "externalId": "myapp-doc-001",
    "format":     "MARKDOWN",
    "editUrl":    "https://myapp.example.com/docs/001/edit",
    "readUrl":    "https://myapp.example.com/docs/001",
})
print(result["data"]["syncPost"]["id"])
```

### Idempotency

Calling `syncPost` again with the same `externalId` updates the existing post in place — same post ID, refreshed content, refreshed `updatedAt`. This is the only way to do "update content of an existing post" through the API.

### Migrating UI-created posts

Posts created in the Slab UI have no `externalId`, so you can't `syncPost` them directly. Migration path:

1. `getPost(id)` to read the legacy content (optional — usually you have the source elsewhere).
2. `syncPost(externalId="myapp-doc-001", content=…)` → returns a new post ID.
3. `updatePost(id=<old-id>, archived=true)` to archive the legacy post. Note: the field is `archivedAt`, not `archived`, in the return type — query that, not `archived`.
4. Rewrite any links pointing at the legacy URL.

### Markdown rendering

Slab parses the markdown server-side and produces clean Quill Delta. We confirmed the following render correctly: H1–H6, bold, italic, inline code, fenced code blocks, links, ordered/unordered lists, blockquotes, `---` divider, **markdown tables → Slab table-embed widgets**. So you don't need a markdown→Quill converter on the client; just pass the markdown string. Our converter ended up unused.

### Topic placement

`syncPost` doesn't take a topic parameter. Synced posts land outside any topic. Follow up with `addTopicToPost(postId, topicId)` if you need them filed. Topic IDs are short slugs (e.g. `zk1m5485` for "Axians / Work instructions"); you can list them via `topics { id name }`.

## Schema gotchas

- The `Post.content` field is a JSON-encoded **array** of Quill ops, not a `{"ops": […]}` envelope. If you ever build a delta yourself for some other tool, drop the envelope.
- Most "is X archived" queries should use `archivedAt != null` rather than expecting a boolean.
- `updatePost` lets you flip `published` and `archived`, change `ownerId`, set `bannerUrl`, `linkAccess`. It is the right tool for post-metadata changes; `updatePostContent` is the wrong tool for everything.
- `Organization` has `host` (e.g. `myorg.slab.com`) and `name`, no `slug`. Useful for building canonical URLs.
- Post URLs are `https://<host>/posts/<id>`.

## Suggested MCP tool surface

For a Slab MCP server, the minimal useful set is:

```
slab.list_posts(query?, topicId?, limit?, cursor?)
slab.get_post(id)                      → { id, title, content, updatedAt, archivedAt }
slab.search(query)                     → ranked posts (already exists in current MCP)

slab.upsert_post(externalId, content,                # the actual write path
                 format = "MARKDOWN",
                 editUrl, readUrl)
slab.archive_post(id, archived = true)               # wraps updatePost
slab.set_post_topic(postId, topicId, attach = true)  # add or remove

slab.list_topics()
slab.get_topic(id)
```

Things to **not** expose because the API can't deliver them:

- `update_post_content` with a Quill delta — broken upstream.
- Any "edit just this section" affordance — Slab only supports full-document upsert.

## Copy-paste cheatsheet for the MCP README

```
# Slab MCP cheat sheet

* Auth header is `Authorization: <token>` — no Bearer.
* Set a User-Agent or Cloudflare blocks you.
* Writes go through `syncPost` with `externalId`. It's an UPSERT keyed on externalId.
* Markdown is supported natively — pass it as a string with `format: "MARKDOWN"`.
* `updatePostContent` exists in the schema but is dead. Don't expose it.
* Legacy UI-created posts can't be edited; create a synced replacement and archive the old one.
* Topics are assigned via `addTopicToPost` after the upsert.
```

## Source for these notes

`outputs/build/slab/` in the SWI Elements.cloud repo:
- `slab_api.py` — minimal GraphQL caller with `get`/`update`/`title`/`probe` subcommands
- `wi_to_markdown.py` — turns a WI dict into the markdown body Slab expects
- `sync_batch.py` — orchestrates per-batch upserts, logs externalId↔postId mapping to `slab_migration.csv`, optional `--archive` to retire legacy posts
- `md_to_delta.py` — Quill Delta converter (built before we discovered syncPost takes markdown directly; kept for reference, not used)
