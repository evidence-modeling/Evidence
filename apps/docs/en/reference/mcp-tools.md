---
title: MCP Tools & Boundaries
description: The six modeling tools, task permissions, write receipts, and recovery.
docType: reference
nxProjects:
  - evidence-protocol
  - evidence-mcp
  - evidence-runtime
covers:
  - libs/evidence-protocol/src/modeling.ts
  - libs/evidence-protocol/src/modelingRequests.ts
  - libs/evidence-mcp/src/modeling.ts
  - libs/evidence-runtime/src/modeling/index.ts
---

# MCP Tools & Boundaries

Built-in Pi and external MCP clients use the same modeling tool schemas. Pi calls the runtime directly; external clients use MCP. `initialize.protocolVersion` is the standard MCP transport version, and `serverInfo` identifies the server software.

Connect using standard MCP initialization; no Evidence-specific capability or version header is needed. Use `tools/list` to discover the tools and input schemas available to the connection, then call `get_state`. On HTTP, continue sending the bearer credential and preserve `Mcp-Session-Id` on subsequent requests, including `DELETE` to end the session. See [Configure AI & MCP](../how-to/ai-and-mcp).

## Permissions and tools

The host binds the workspace, model, caller and permissions. A tool request cannot supply a workspace path, a model document, permissions or an approval flag. `R` (discussion only) exposes four tools; `W` (model editing) exposes six; `A` (review task) is scoped by a trusted host to the selected review item and permitted objects and fields. The host checks permissions again on each call. `review` is a query even when available.

| Tool         | Modes     | Request and purpose                                                                                                                                                                                                                                                                                                                           |
| ------------ | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_state`  | R / W / A | Pass `{}`. Returns the current `base`, model, mode, selection, target, pending-item summary, and guide version. If `selection` is `null`, use the outline to choose a target.                                                                                                                                                                 |
| `read_guide` | R / W / A | Pass `{}` to open the bundled guide index or `{"path": "…"}` to read one entry. Guides do not read workspace files.                                                                                                                                                                                                                           |
| `inspect`    | R / W / A | Pass `view`. Start with `outline` or `search` with `query`. `detail`, `sources`, `bindings`, `rule_scope`, `impact`, `report`, `openapi`, and `implementation` require `ref`. Engineering views are read-only: they do not publish or run HTTP acceptance. `operation` checks an original receipt using the caller's own operation reference. |
| `execute`    | W / A     | The only write tool. Pass `operationId`, `base`, `description`, `intent` and either an EML `program` or `editId`, `editVersion`, `edits`. `preview` checks a draft; `apply` requests a commit.                                                                                                                                                |
| `rehearse`   | R / W / A | Pass `ref`, `base` and `mode`. `replay` uses a saved example and takes no `changes`. `what_if` requires nonempty `changes` to vary example inputs, timestamps or evidence availability. It never edits rules or writes to the model.                                                                                                          |
| `review`     | W / A     | `view: "pending"` lists items. `"impact"` and `"decision"` also require `ref` and return impact or a decision recorded by the host. Approval or rejection happens in the trusted host, not through MCP.                                                                                                                                       |

`base` is the current `{revision, digest}`. Use the complete returned object, not a hand-entered digest or the revision alone. A `ref` is a host-issued `{kind, id}` in the current grant, not a title, displayed step number or path. Use `fields`, `depth` (0–2) and `limit` (default 10, maximum 30) to narrow supported queries. If a result has `nextCursor`, pass it with the same query; start again if the model or grant changes. Absence from the first page is not evidence an object is missing.

You can also inspect relationships and API candidates. For `relationships`, use a context `ref` for internal and visible cross-context links, or an entity `ref` for its adjacent links. With full-model access, `topology` takes a model or context reference and pages through candidate boundaries and cross-context connections; `next_hops` takes a role reference and lists entry points when `routeId` is omitted. Pass a `routeId` from that result to inspect reachable links and actions. These are model projections, not authorization at a live endpoint or HTTP acceptance results.

Clients should not rely on `get_state.data.budget`. Use the current operation result to determine whether the next step needs more facts, a correction or approval.

## Read guidance by path

Start with `read_guide({})` (equivalent to `{"path": "index"}`), then follow the `related` links that suit the current task. You can also open a known path directly, such as `eml/language`, `methods/first-draft`, or `diagnostics/repair`. For example, follow the index to `methods/first-draft`, then open the runnable `patterns/repair-return` example. The returned `version` identifies the guide content.

A successful result has `data` with `version`, `path`, `title`, `kind` (`index`, `guide`, `example`, or `diagnostic`), `text`, optional `examples` (an array of EML program strings), and `related` links (`path`, `title`, `when`). Each call returns one entry, with no pagination or multi-topic request. Pagination for `inspect` is unchanged. An unknown path returns `status: "invalid_arguments"` and `reason: "guide.not_found"`; use `next.path` to reopen the index. If a write diagnostic includes `guide`, read that value as a guide `path`.

## Example: inspect sources before previewing or rehearsing

These are the `name` and `arguments` objects for `tools/call`. Read the state and request an outline to get object references:

```json
{ "name": "get_state", "arguments": {} }
```

```json
{ "name": "inspect", "arguments": { "view": "outline", "depth": 1, "limit": 10 } }
```

Story references always use `kind: "story"`, including for stories with `composition`. Use a returned story or step reference with `inspect` and `view: "sources"` or `"bindings"`. Request only the fields you need. For a saved story, call `rehearse` with `mode: "replay"`, the current `base` and the story reference. Read `passed`, the step coverage and the reported gaps; a successful tool call is not a passing rehearsal.

Before writing, read `eml/language` and any relevant entries with `read_guide`. This preview adds a party in an authorized writable model. Replace the illustrative `base` with the one from `get_state`. Use a new UUID for each new logical operation.

```json
{
  "name": "execute",
  "arguments": {
    "operationId": "66c6b177-f817-4211-a8c2-116fa0cc5a91",
    "base": { "revision": 12, "digest": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    "description": "Preview adding a buyer",
    "intent": "preview",
    "program": "const d = Context(\"Procurement\", {kind: \"domain\"})\nParty(\"Buyer\", {domain: d})"
  }
}
```

EML is a bounded language for one edit, not JavaScript or a model source file. A preview neither saves nor approves. Inspect the diff, then use a new operation ID for `apply`. An EML program cannot wrap a lower-level operator name or a legacy JSON payload.

For stories, start with `read_guide({"path":"eml/scenes"})`. Use `Story` to begin, `Narrate` for prose and `Call` to reuse a story. `Create` creates a resource or evidence record depending on the target type. `Read` takes `cardinality: "one"` (default) or `"many"`. `Update` takes `mode: "partial"` (default) or `"full"`. `Delete` removes a resource. Evidence cannot be updated or deleted. EML allows defaults; [story JSON](./dsl-schema) requires those parameters explicitly in `operation`.

For derivations and guards, see `read_guide({"path":"eml/rules"})`. Use `If(condition, whenTrue, whenFalse)` for confirmed policy branches. The condition must be Boolean, and both branches must have the same type as each other and the result expected by the target field or guard. Quoted text is not an executable formula. After saving, replay the previous and new cases separately. Do not infer rules from independent expected results.

This `program` records only what was said. It can be previewed or saved, but contains no operation to verify:

```text
const story = Story("Discuss travel plans", {provenance:"simulation"})
Narrate(story, {id:"talk", text:"They discussed dates but have not decided whether to go."})
```

Group consecutive steps with the same `sectionId` and `title`. To edit, use `inspect` to check the current story and step IDs, then locate them with `FindStory` and `Step`. Use `ChangeStep` for an existing operation, `Call` with `bindings` for inputs and `Use` for prerequisites or delegation. A tool `ref`, a source step ID and a replay occurrence reference are not interchangeable.

To record an assumption or dispute, read `eml/review` and use `Assume` or `Dispute` to describe an item supported by business evidence. Saving a review item does not confirm the assumption or settle the dispute. EML cannot preapprove it or invent a source value.

In `inspect` results for `sources`, `valueType` is optional. For `timestamp` values, you can display the time with its recorded offset. Keep the original `value` for verification. Don't infer that an ID is a timestamp from its shape.

When a source includes `declaration`, `declaration.title` names the modeled object and `declaration.rule` points to the rule declaring the value. Trace the object reference and field, not the amount. Matching a declared price to a simulated payment does not establish that someone paid. Check the relevant pages of sources before concluding there is no declaration.

## Follow the actual receipt

| Status                                   | Next action                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `previewed`                              | Review the unsaved diff, impact, gaps and required approvals.                                                                                                                                                                                                           |
| `invalid` / `needs_facts`                | Inspect the diagnostic location or supply verified facts. Repair the original draft with its `editId`, `editVersion` and local `edits: [{find, replace}]`. Use a new operation ID for the repair.                                                                       |
| `needs_approval`                         | Stop writes and wait for the trusted host to decide on this proposal. Agreement in chat is not authorization. An external client cannot approve on the user's behalf.                                                                                                   |
| `committed` / `unchanged`                | `committed` gives the new `base`, checkpoint and checks; the change was saved. `unchanged` creates no revision. Saving does not prove replay or HTTP acceptance passed.                                                                                                 |
| `stale` / `denied`                       | Reread current state after `stale`. Stop on `denied`; do not switch tools to bypass the grant.                                                                                                                                                                          |
| `unknown` or disconnect after submission | Keep the original operation ID and do not resubmit the write. Use `inspect` with `view: "operation"` and `{ "kind": "operation", "id": "original operation UUID" }` in `ref` under the same authorization identity. If still unknown, do not report success or failure. |

A `committed` receipt may include `storyChanges`. `stories` counts authored stories added, changed or removed; `operations` counts changed operation steps, including queries. Narration, references, repeated calls and derived projections do not add operations. These are not project totals or acceptance results. Reopening the workspace or narrowing the grant can leave the summary unavailable. Do not treat missing counts as zero or infer them from `changes`. Update clients with strict receipt schemas.

Transport and parameter errors are not business receipts. On a connection error, check MCP initialization and credentials. If a tool is unavailable, check `tools/list` and the connection's grant. Prefer `structuredContent` for a tool's business result; don't infer a commit from chat text.
