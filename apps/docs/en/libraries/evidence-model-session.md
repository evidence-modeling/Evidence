---
title: evidence-model-session Library
description: Typed model operators, atomic transactions, immutable editing state, undo and redo, and editor selection.
docType: library
nxProjects:
  - evidence-model-session
nxTargets:
  - evidence-model-session:build
  - evidence-model-session:test
  - evidence-model-session:typecheck
  - evidence-model-session:lint
covers:
  - libs/evidence-model-session/src/index.ts
  - libs/evidence-model-session/src/operators/registry.ts
  - libs/evidence-model-session/src/session/transactions.ts
---

# `evidence-model-session` Library

This page documents the typed library and manual editing entry points. Operator names below are not MCP tools and cannot be passed to Pi. For agent use, see [modeling tools](../reference/mcp-tools).

`@evidence/model-session` owns model edits. It uses the read-only graph from [`evidence-model-core`](/en/libraries/evidence-model-core) and canonical route addresses from [`evidence-fulfillment`](/en/libraries/evidence-fulfillment) to keep story path parameters aligned when an entity key changes. It never writes files or calls IPC.

- **Local edits:** `createModelSession` owns the active document, lazy graph, selection, and undo/redo history. Dispatch a typed `OperatorCommand` through `session.dispatch`, not through a private mutator.
- **Desktop edits** run in the CLI runtime. The renderer reads `@evidence/model-session/view` and submits intents against the confirmed revision. Reload a stale snapshot before resubmitting.
- **Selection:** `describeSelectionContext`, `selectedEntityDetails`, and `selectionOperators` adapt an ordered selection to graph facts and typed commands. Pure graph queries stay in core.

```ts
import { createModelSession } from '@evidence/model-session';
import { createEmptyDomainModel } from '@evidence/schema';

const session = createModelSession({ document: createEmptyDomainModel() });
session.dispatch({
  operator: 'upsert_stories',
  input: {
    storySources: {
      upsert: [
        {
          type: 'story',
          id: 'story.outing',
          title: 'Plan an outing',
          provenance: 'simulation',
          inputs: {},
          scenes: [
            {
              id: 'plan',
              title: 'Pick a date',
              steps: [{ kind: 'narrative', id: 'talk', text: 'They agreed to go on Friday.' }],
            },
          ],
        },
      ],
    },
  },
});
session.undo();
```

Use `grow_domain`, `grow_contract`, and `grow_fulfillment` for domain aggregates, agreements, and fulfillment. Use `trace_evidence` to add upstream data and derivation to an existing record. Use `upsert_entities`, `delete_entities`, `upsert_relationships`, `delete_relationships`, `upsert_stories`, `delete_stories`, `mutate_rules`, and `update_model_manifest` for general editing. For flows that support renaming, preview the impact first, then commit it atomically with `rename_flow`. The business review operators are `record_assumptions`, `resolve_assumptions`, `upsert_dispute_playbacks`, `spawn_variation_story`, and `roleify_and_invert_dependency`. The desktop owns `review_dispute` and `rename_ubiquitous_term`.

Use `tracesTo` on a downstream record or domain `thing` to name the upstream `targetRef`, with an optional `label` and applicable `cardinality`. Set `playedBy` on a Party Role to a domain party, on a Context Role to a contract in another context, and on an Evidence Role to a moment record in another context or a local Context Role. Use the relationship operators to edit individual edges. `trace_evidence` identifies the existing record with `anchorEvidenceRef` and commits supporting records, boundary roles, references, derivation rules, and field sources atomically. A derivation is triggered by its target field and defaults to that field’s value type.

Entity and relationship edits accept entity references by key or UUID. A batch generates one transaction with forward and inverse patches. Editing a single entity or relationship uses a one-item array.

In `upsert_stories`, `storySources.upsert` saves complete `type: "story"` objects by ID, not partial field merges. Story sources reference entities by UUID. To delete, use `storySources.remove: [{ type: "story", id: "story.outing" }]`. Update a referenced story and its callers in one batch, submitting each ID only once. Edit the referenced source for shared changes or use `overrides` on a reference step for just that call. Generated groups cannot be edited. After a story format migration, reopen the session rather than reusing transactions or undo checkpoints.

Services and tests use `session.dispatch(command)` too. It returns the current `document`, the operator-specific `result`, and a `transaction` with the actual changed IDs and forward and inverse patches. A no-op returns `transaction: null` without adding an undo entry. Do not infer the full impact of a batch from `result.createdIds`.

For an existing `ChangePlan`, call `session.preparePlan(plan, scope)`. Only a `prepared` result can be published. Preparation changes neither the live model nor undo history. If the baseline changes before publication, replan against the new snapshot. The host supplies authority independently of command origin.

```sh
pnpm nx run-many -t build,typecheck,lint,test -p evidence-model-session
```

See [Model Building, CEL & Static Gates](/en/architecture/model-and-derivation) for the UI and MCP write flow.
