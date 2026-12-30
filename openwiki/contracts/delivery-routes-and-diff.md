---
type: contract
title: "Delivery routing, snapshots and contract diff"
description: "How story usage determines public operations, how to compare releases with oasdiff and how to review removals before synchronization."
tags: [api, delivery, routes, openapi, oasdiff]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-a965c9157c2ae7565de28ee8
    resource: repo://docs/api-projection.md
  - id: openwiki-source-d0f0c50af79c1c9e74ccaeb4
    resource: repo://libs/evidence-acceptance/src/diff/compareContracts.ts
  - id: openwiki-source-d7e13f22c3acec1fe75d3f7c
    resource: repo://libs/evidence-acceptance/src/diff/oasdiffRunner.ts
  - id: openwiki-source-3ff920acca6046b36bfb203f
    resource: repo://libs/evidence-api/src/openapi/contractBuilder.ts
  - id: openwiki-source-c8b6a1aaa064c81359698781
    resource: repo://libs/evidence-api/src/openapi/contractSchemas.ts
  - id: openwiki-source-c2661f92a019ff62d0f18c05
    resource: repo://libs/evidence-api/src/projection/routes.ts
  - id: openwiki-source-f99a8ad205e191b6e17d7c5b
    resource: repo://libs/evidence-api/src/projection/topology.ts
  - id: openwiki-source-c4587f38eab65766d8c388d0
    resource: repo://libs/evidence-fulfillment/src/delivery/segments.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Delivery routing, snapshots and contract diff

## Logical services and addresses

Each active Context projects one service with a stable ID. Exact routes and prefixes follow effective routes. Cross-context evidence-slot supply takes precedence over Context type when classifying a capability boundary; otherwise the boundary is channel, domain or fulfillment. An asynchronous capability edge does not imply a webhook.

Evidence facts have a canonical top-level URI derived from their business key. Creation follows the authorizing relationship: `POST /designs/{designId}/renovations` can return `/renovations/{contractId}`. Domain resources retain their aggregate hierarchy. Internal UUIDs and deployment choices do not become public prefixes.

URI collisions have deterministic suffixes. Operation IDs use the verb and business name. Domain writes require explicit roots and role grants; an entrance may be anchored to a participant and a response to its predecessor.

## Check roles and field ownership

Bound parties read a contract. Fulfillment and breach writes require the responsible role; an explicit local third-party callback may confirm fulfillment. Proposal signing normally uses a played channel party other than the responsible proposer, falling back to all played parties when there is no responsible role or no alternative. Domain writes use local grants and aggregate ownership.

POST accepts caller fields only and rejects extra fields. The service allocates the ID before guards and derivations. Posting `id` returns `422 input.forbiddenField`; a request with no caller fields uses `{}`. Derived and service-owned values are read-only.

Asynchronous fulfillment returns 202 and a request `Location`. For a shared confirmation, `request_ids` must be nonempty and unique.

## Compare releases

The release is one self-contained OpenAPI 3.1 file, not a tree of external references. `evidence diff` accepts exported workspaces or standalone contracts. Separate topology and interaction maps describe business seams, actions and problems.

For model snapshots, `compareContracts` rejects different model IDs or error diagnostics, validates both final OpenAPI documents and includes both model digests with the comparison.

The native runner uses the installed oasdiff binary or an explicit executable such as `EVIDENCE_OASDIFF_BIN`. It checks the package version, writes canonical inputs in a temporary directory and disables external references for the changelog and structural diff.

## Retire an operation safely

Automatic replacement stops at `API_CONTRACT_STORY_REMOVED`. Inspect `evidence diff --review-removals`, then approve only that change with `evidence export --confirm-removal <digest>`. Changing either contract invalidates the digest. For a transition period, `--deprecate-removed <ISO-date>` keeps the operations in OpenAPI but removes live HAL links. The service must still serve them until retirement.

Desktop and watch synchronization publish the latest verified disk revision. A blocked sync retains the previous release and suite. Replacement checks the prior acceptance tree for modifications and extra files. Files are replaced individually with the manifest and status last; verify digests and retry inconsistent reads.

See [API projection](./api-projection.md), [sensor gates](../agents/sensor-orchestration.md) and [CLI governance](../workflows/cli-governance.md).
