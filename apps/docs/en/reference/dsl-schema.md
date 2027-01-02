---
title: DSL & JSON Schemas
description: JSON schemas, identifiers and operation semantics for the FM manifest, entities, relationships, rules and authored stories.
docType: reference
nxProjects:
  - evidence-schema
nxTargets:
  - evidence-schema:test
covers:
  - libs/evidence-schema/schemas/*.schema.json
  - libs/evidence-delivery-contracts/schemas/workspace-config.schema.json
  - libs/evidence-schema/src/model/*.ts
  - libs/evidence-schema/src/story/*.ts
---

# DSL & JSON Schemas

Evidence captures business agreements in a language-independent JSON AST (`ruleLanguage: "CEL"`). `@evidence/schema` publishes the model schemas and `@evidence/delivery-contracts` publishes the workspace configuration schema.

- [`model.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/model.schema.json)
- [`entity.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/entity.schema.json)
- [`relationship.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/relationship.schema.json)
- [`rule.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/rule.schema.json)
- [`story.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story.schema.json)
- [`story-catalog.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story-catalog.schema.json) (an array of stories, not another source file)
- [`workspace-config.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-delivery-contracts/schemas/workspace-config.schema.json)
- [`compiled-model.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/compiled-model.schema.json) (compiled document snapshot emitted by `evidence compile`)
- [`traceability.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/traceability.schema.json) (attribute lineage graph emitted by `evidence lineage`)

## 1. Model Manifest (`model.json`)

Declares the model ID, name, rule language, and required verification entry contexts (`entryContextRefs`):

```json
{
  "type": "fm_model",
  "id": "commodity-rfp",
  "name": "商品询价与订单签约",
  "ruleLanguage": "CEL",
  "entryContextRefs": ["c4ba2d7b-cf05-58b9-95e4-d24365c36c34"]
}
```

## 2. Entities (`entities/*.json`)

Every entity carries a permanent UUID `id`, a globally unique business `key` (used for file names and derived API routes), an English business `name`, and a Chinese display `label`.

| `category`    | Allowed `kind` Values                                                                              | Notable Fields                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context`     | `contract`, `pre_contract`, `domain`                                                               | Cannot carry `contextRef`                                                                                                                                                               |
| `participant` | `party`, `thing`                                                                                   | `thing` requires `contextRef`; `access` grants domain operations                                                                                                                        |
| `role`        | `party`, `domain`, `third_party`, `context`, `evidence`                                            | Requires `contextRef`; cannot carry `responsibleRoleRef` or `roleRefs`; `domain`/`third_party` may declare `capabilities`                                                               |
| `evidence`    | `rfp`, `proposal`, `contract`, `fulfillment_request`, `fulfillment_confirmation`, `other_evidence` | `responsibleRoleRef`, `stage`, `fulfillmentAction` (request only), `asyncAcceptance`, `callbackRoleRefs`, `delivery` (confirmation only), `entryPlacement`, `subjectMatter`, `roleRefs` |

### Role Capabilities & Advanced Semantics

- **Boundary Capabilities (`capabilities`)**: `role.domain` and `role.third_party` can declare operations with `name`, `label`, `description`, `inputs`, `outputs` (min 1), plus optional `errors` (`code`, `label`, `httpStatus: 409 | 422 | 502 | 503`, `retryable`) and `idempotency` (`none` / `natural-key` / `idempotency-key`). For third-party operations, delivery adds missing retryable `502`/`503` responses and passes a generated idempotency key to the provider when the mode is omitted or `none`. The source model is unchanged.
- **Business state changes in offline rehearsal**: A capability operation can declare `storyStateChanges`. Each binding names `entityRef` (the business object's UUID), `field` (the target attribute), and three distinct outputs from the same operation: `instanceIdOutput` must be an `id` for that instance, and `beforeOutput` and `afterOutput` must match the attribute's type. Bind all three outputs to receipt attributes with `capability-output`, then supply the observed examples in the story step's `values`. Desktop shows a row only when all three samples are present and the value changed. This is an offline example, not a live HTTP acceptance result.
- **Channel entrances**: A unique primary `references` edge with `targetCardinality: { "min": 1, "max": 1 }` nests an entry under its Domain participant. `entryPlacement: "top_level"` overrides nesting. Multiple or repeatable subjects stay top-level and supply instance IDs in the body. A service-only entry may declare `subjectMatter: "service"`.
- **Negotiation and signing**. Within one `pre_contract` Context, each later RFP or Proposal references its predecessor of the opposite kind. The chain must be acyclic. Only a Proposal with no subsequent response can use `signs` to create a Contract. An RFP cannot sign, even if it ends the chain. The caller supplies the agreed terms by value at signing.
- **Async Acceptance & Callbacks**: Only `fulfillment_request` may declare `asyncAcceptance: true` (`202 Accepted` with `ev:result` polling on GET); `fulfillment_confirmation` may set `callbackRoleRefs` to authorize a local `role.third_party` callback caller.

### Attribute Time Roles & Provenance Rules

- **`timeRole`**: `started_at` (`start`) and `expired_at` (`deadline`) on `rfp` / `proposal` / `fulfillment_request`; `signed_at` (`occurrence`) on `contract`; `confirmed_at` (`occurrence`) on `fulfillment_confirmation`; `created_at` (`occurrence`) on `other_evidence`. Any attribute with a `timeRole` must use `valueType: "timestamp"`, `required: true`, and `keyData: true`.
- **Attribute sources**. An attribute cannot declare both `source` and `derivedByRuleRef`. `source.kind` accepts three values.
  - `fact` records a fact established by the evidence itself. It is valid on `fulfillment_request`, `fulfillment_confirmation`, and `other_evidence`.
  - `reference` uses `entityRef` and `attribute` to point to a type-compatible field on a contract, a domain participant, or another evidence record. A contract cannot use a channel or any of its evidence as `source.entityRef`. It also cannot link back to channel evidence via `references`.
  - `capability-output` uses `roleRef`, `operation`, and `output` to bind a type-compatible capability result. The evidence links to the role via `references` or `callbackRoleRefs`.

## 3. Relationships (`relationships/*.json`)

| `kind`       | Purpose                                                                                                           | Constraints                                                                                                                                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `references` | Links between evidence, contracts and subject matters, requests and confirmations, or cross-contract dependencies | Supports `flowKind` (`primary` / `breach_compensation` / `escalation`) and endpoint cardinalities (`min`, `max: number \| "many"`). `terminalRemedyKind` (`lawsuit`, `arbitration`, `contract_termination`) requires `flowKind: "escalation"`. |
| `signs`      | A terminal `proposal` in `pre_contract` signs a `contract` in a Contract Context                                  | Both endpoint cardinalities are optional. Only `primary` flow is allowed. Omit `terminalRemedyKind`.                                                                                                                                           |
| `plays_role` | Binds `Party → role.party` or `Evidence → role.evidence`                                                          | Disallows `sourceCardinality` and `targetCardinality`; `flowKind` (if present) must be `primary`.                                                                                                                                              |

Reuse one `Party` across contexts. Assign roles by responsibility, not by page or API. A reader buying their own subscription can be the buyer in that contract. Store membership status on a domain resource and model a separately granted, renewable or redeemable entitlement as its own resource. A `role.domain` calculator can supply an expiration date to an evidence field. The calculation neither creates the entitlement nor confirms fulfillment.

A `Party → role.party` assignment may list representatives in `representativeRefs`. Each entry must be the UUID of a different party from the principal, with no duplicates. Authority applies only to this principal and role. It does not change the contracting party or grant other roles. An omitted or empty list grants no authority. Older strict validators reject models containing this field.

Example `plays_role` binding from `video-vip-membership`:

```json
{
  "type": "relationship",
  "id": "relation.confirmation.auto-debit-role.recharge-confirmation",
  "kind": "plays_role",
  "sourceRef": "89f27bf7-47a6-595b-b50a-8ece8b1cc9ed",
  "targetRef": "5a519521-61de-5f6d-8198-97ac3ef6ab99",
  "label": "自动代扣回执作为主协议当期的充值确认"
}
```

## 4. CEL Rules (`rules/*.json`)

Supported `kind` values: `derivation`, `precondition`, `invariant`, `eligibility`, `completion`, `breach`. `derivation` rules require a `target` (`entityRef` + `attribute`). `bindings` map CEL identifiers to either single (`one`) or collection (`many`) entities or typed values. Supported `resultType`s: `bool`, `int`, `uint`, `double`, `decimal`, `string`, `bytes`, `timestamp`, `duration`, `date`, `money`, `enum`, `id`, `list`, `map`, `dynamic`.

`trigger.event` specifies when to run a check. The entity type at `trigger.subjectRef` determines whether the rule applies to a domain resource or evidence. Both support `before_write` for a `precondition` and `on_write` for an `invariant`. Evidence also supports these checks:

- Use `before_write` for `eligibility`.
- Use `on_write` for `completion` or for a `breach` based on an actual confirmation. Set `subjectRef` to the fulfillment confirmation and `requestRef` to the request it confirms.
- To detect a missing confirmation at the deadline, use `breach` with `on_deadline`. Set `subjectRef` to the request itself and omit `requestRef`.

Only the three rule kinds below accept `counterexamples`. Each example identifies an existing positive step with `storyId` and `atStepId` and has its own `id` and `title`. Use `inputs` to override values and `expect` only for additional business assertions.

By default, acceptance replays all operations before the target step. With `basedOn`, replay stops after the last referenced step in story order and then attempts the target operation. Fulfillment requests use the specified evidence, and domain writes use the aggregate version at that point. For example, cite only the signing step to verify that work cannot start before the deposit arrives.

Acceptance replays the prefix and checks that the named rule rejects the write. Both runtimes derive the HTTP status and `ProblemDetails.code` from `rule.kind`. The compiler supplies `$.status`, `$.code`, and `$.failedRuleRef` and rejects those keys in `expect`.

| `rule.kind`    | HTTP status | `ProblemDetails.code` |
| -------------- | ----------- | --------------------- |
| `eligibility`  | 422         | `guard.rejected`      |
| `precondition` | 409         | `guard.rejected`      |
| `invariant`    | 409         | `invariant.violated`  |

## 5. Stories (`stories/story--<slug>.json`) {#[object Object][n]}}

Each source file holds one `type: "story"` object with `id`, `title`, `inputs` (input names to entity references, or `{}`) and `scenes`. Optional `provenance` is `simulation` or `record`; neither certifies the facts or a passing test.

Example: `.evidence/model/stories/story--choose-event.json`. Substitute the UUIDs of your domain context, event aggregate root and visitor role. The event resource must grant public `list` access.

```json
{
  "type": "story",
  "id": "story.choose-event",
  "title": "Choose an event",
  "provenance": "simulation",
  "inputs": {},
  "contextRef": "c4ba2d7b-cf05-58b9-95e4-d24365c36c34",
  "rootEntityRef": "ec0c4357-1083-445f-808f-028e19f63603",
  "scenes": [
    {
      "id": "browse",
      "title": "Browse events",
      "steps": [
        {
          "kind": "operation",
          "id": "open",
          "actorRef": "90195af2-63e5-4b79-b157-a23c011bf268",
          "activity": "List public events",
          "objectRef": "ec0c4357-1083-445f-808f-028e19f63603",
          "operation": { "action": "read", "cardinality": "many" },
          "scope": "public"
        },
        { "kind": "narrative", "id": "think", "text": "Lin waits for a friend to decide before signing up." }
      ]
    }
  ]
}
```

- A story `id` follows `DomainIdSchema`: start with a lowercase letter and separate lowercase alphanumeric segments with dots or hyphens. Use the full ID, not a filename or title. Link model entities by lowercase UUID, not business key.
- Include at least one scene, each with a unique `id`, `title` and nonempty `steps`. Scene and step IDs match `^[a-z0-9][a-z0-9._-]*$`. Step IDs are unique across the story and cannot start with `input.`. Preserve them when moving or editing a step so counterexamples and reviews still point to it.
- Mix `narrative` (prose in `text`), `operation` (an action on an object) and `reference` (a call to another story) in the same scene. Prose neither creates evidence nor sends a request. Call another story for reuse, e.g. `{ "kind": "reference", "id": "outing", "storyRef": "story.choose-event", "bindings": {} }`. References must be acyclic.
- `bindings` supplies each input of the called story from `input.item` or an earlier call such as `publish#created` (call step ID and called step ID). Bind only type-matched single instances, not lists. Use `overrides` for one occurrence; edit the referenced story to change all uses.
- The optional `composition` field configures replay for this story. It has no ID of its own. `rootStoryRef` names the entry point; `prerequisites` can list distinct prerequisite story IDs in execution order. `prerequisiteBindings` substitute prerequisites and `roleBindings` resolve delegation. Resolve `NEEDS_REBIND` before proceeding.
- In `prerequisiteBindings`, set `targetRef` to the root prerequisite key (`alias` if present, otherwise `storyId`) or `storyId#key` for a nested story. Specify at least one of `providerStoryId` to switch providers, `stepId` to set the cutoff, and `instanceOverrides` to configure the rehearsal. Replacements preserve the reference prefix. Duplicate targets and changes to `forkedFrom` are invalid.
- Each `roleBindings` entry sets `slotStepRef`, `providerStoryId`, `returnStepId`, and an `inputBindings` map from provider inputs to preceding facts. The returned evidence must play the slot's role via `plays_role`. An optional `alias` isolates repeated calls. Bind every reachable slot and omit slots beyond a fork cutoff.

Use `evidence story show <id> --json` for the story and replay. Narrative order alone creates no execution dependency. Unbound fragments do not export standalone acceptance flows.

## 6. Operations and domain resources {#[object Object][n]}}

A `kind: "operation"` step requires `id`, `actorRef`, `activity`, `objectRef` and `operation`. The `operation` object has four possible `action` values. The target and parameters determine execution semantics; never put `list`, `replace` or an HTTP method in `action`.

| `operation`                                  | Meaning                                                                            |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| `{ "action": "create" }`                     | Create a resource or evidence record. For a child, name its parent in `parentRef`. |
| `{ "action": "read", "cardinality": "one" }` | Read one item. Use `many` for a collection.                                        |
| `{ "action": "update", "mode": "partial" }`  | Patch a resource. Use `full` to replace it. Both require `targetRef`.              |
| `{ "action": "delete" }`                     | Delete the resource at `targetRef`. Do not send `values`.                          |

- Set `contextRef` and `rootEntityRef` on the story or operation as needed. Each domain resource must have a unique path via same-domain `references` to a root in the context's `rootRefs`. Keep transaction prices on evidence and describe external services with capabilities.
- `targetRef` names `input.<name>` or an earlier live single-instance step. `actorSlot` defaults to `primary`; `foreign` identifies another subject. Use `asOf` for business time, `expect` for response JSONPath assertions and `values` for samples. `immutable: true` on a participant attribute excludes it from request bodies; evidence attributes cannot use that flag.
- Grant each operation in the participant's `access` array. For example, `{ operation: "update", scope: "own", roleRefs: [editor UUID] }` grants neither creation nor reads. Writes (`create`, `update`, `replace`, `delete`) name local party roles in `roleRefs`. `own` limits writes to the player's aggregate; `global` requires a role without a player. Omitted operations are not granted.
- Participant permissions belong in individual `access` entries. A contract’s `roleRefs` name the contracting roles; they do not grant resource operations.
- For domain resources, a `precondition` with `trigger.event: "before_write"` compares `previous` and `next` (`previous` is null on create, `next` is null on delete). An `invariant` with `trigger.event: "on_write"` checks the candidate tree before commit. Both use the participant UUID as `trigger.subjectRef`. Bind `column` to the column UUID to require `column.status == 'published' ? size(column.chapters) >= 1 : true`. The current acceptance compiler captures generated IDs and the latest strong aggregate `ETag` for subsequent writes.

## 7. Creating evidence and branching {#[object Object][n]}}

To create evidence, use `operation: { action: "create" }`. `actorRef` names the acting role and `objectRef` the evidence type or local `role.evidence` slot. Bind the slot to the record returned by the provider story. `targetActorRef` can identify the receiving role. Use `basedOn` to cite the evidence that justifies the new record. Evidence can be created and read but never updated or deleted.

If a receipt promises delivery of a resource, declare `delivery` on its `fulfillment_confirmation`, for example `{ requestRef: request UUID, resourceRef: membership UUID, requestUse: "order", resultUse: "right", sharedUses: ["beneficiary", "payment"] }`. Pass concrete instances via `bindings` when calling another story. The resource creation, update or replacement binds `uses.order` to the request. The receipt cites that same request in `basedOn` and the write result in `uses.right`. Optional `sharedUses` checks named facts or grounds such as the payment against the request's causal chain. `invariantRefs` can name `on_write` invariants on either the resource or the receipt. Each rule’s `trigger.subjectRef` identifies which object it checks. Ordinary payment callbacks need no delivery declaration, and subsequent reads need no new receipt.

In offline orchestration, a step that expects rejection (for example, `expect: { "$.status": 403 }`) can continue only after an actual matching rejection. A rejection cannot produce a bindable instance, delete an existing resource, or supply evidence for a role. Use `counterexamples` for HTTP rule rejection tests.

- `prerequisites` contains `{ storyId, stepId?, alias? }`. A step anchor limits replay to a prefix; an alias isolates each repeated instance. Use `storyId#stepId` or `alias#stepId` for preceding evidence. A delegation provider declares required evidence in `inputs` and uses `input.<name>` in `basedOn` or `pathParameters.stepRef`. Use `fixtures` to seed existing domain participants for replay. Role settings such as `cast` remain available.
- `kind: "breach_branch"` must fork within the same contract. Anchor `forkedFrom.stepId` to a fulfillment request or evidence with an outgoing `breach_compensation` or `escalation` reference, not a role slot. Optional `forkedFrom.asOf` must fall between the parent anchor and the first branch step, inclusively, including after clock shifts.
- A fork cuts off that instance at the anchor. Use separate aliases to rehearse both normal completion and breach. For cross-contract recovery, use a `primary` story and cite reachable evidence from each upstream breach branch in a local `basedOn` or `pathParameters.stepRef`.
- The first cross-role record starts this fulfillment flow only. Mix prose and operations in a scene to describe activities such as previewing, deciding to buy, and receiving a receipt. Do not invent evidence to stand in for narration. Keep UI test requirements in the product repository.

### Query steps {#query-steps}

For a single item at a nested address, use `contextual_detail` and supply `targetRef` for the existing item. Do not combine this with a HAL link. Delivery requires exactly one matching nested item route.

A standalone query is still a story operation. A `read` action requires `cardinality`. For `one`, the default `readKind` is `canonical_detail`. Normally supply `targetRef`; it can be omitted with an explicit `canonical_detail` or `async_poll_result`. For `many`, the default is `contextual_collection` with a `parentRef` or `top_level_collection` without one. A list is not a single-instance output.

Both `actorRef` and `deniedActorRefs` must identify possible callers. Domain reads and writes and evidence queries require `role.party`. A local `role.third_party` can also create a fulfillment confirmation if listed in its `callbackRoleRefs`. Delegating a callback does not transfer responsibility. Calculators, evidence slots and context slots cannot act as callers.

Grant `read` and `list` separately in the domain resource's `access`. Omit roles for `public`; use `roleRefs` for `own` and `authorized`. The latter can use a CEL `condition`, e.g. `entitlement.reader == actor && entitlement.column == target.id && asOf < entitlement.expires`. `actor` is the trusted principal ID, `target` the actual resource and `asOf` the business timestamp. Declaring `entitlementTypeRef` requires a boolean condition checking `entitlement`. Story queries cannot grant additional rights. Use `expect: { "$.status": 403 }` for a denial example.

The modeling assistant can use EML `Change(resource, {access: [...]})` to replace the full grant list. Inspect the current list first and retain every operation still needed. Use `Change(receipt, {delivery: {request: order, resource: right, requestUse: "order", resultUse: "right"}})` with verified references to the existing receipt, request and resource. Use `access: false` or `delivery: false` only to remove the entire declaration. Preview and approve the change, then replay affected stories.

`scope` is required: `public`, `own`, or `authorized`. `deniedActorRefs` cannot deny the acting role, contain duplicates, or apply to public queries. `entitlementRef` on a query is only for `authorized` scope and names the domain resource input that records the entitlement, not a role or payment receipt. `queryParams` and `halRel` describe call parameters and link relations; they do not grant access. Standalone queries can mark their origin as `authored` or `ai_derived`; neither value establishes authorization or publication. See [queries and removal](./cli#queries-and-removal-review) and the [API boundary](../concepts/model-to-api-binding).

See [`story.schema.json`](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/schemas/story.schema.json) for the source contract. The compiled snapshot keeps the authored `stories`. Query indexes and expanded calls are derived on demand, not written to the snapshot or source files.

## Related Reading

- [`evidence-schema` Library](/en/libraries/evidence-schema) — TypeScript SDK types, two-stage static validation API, and read-only domain queries.
- [Validation Codes & Stage Gate Diagnostics](/en/reference/diagnostics) — lookup table for `ValidationCode`, scope completeness blockers, and CEL lineage errors.
- [Module 1: Schema Contracts & Workspace IO](/en/architecture/schema-and-io) — architectural boundaries between the schema ring and disk persistence.
