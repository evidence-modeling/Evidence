---
type: contract
title: "API projection and hypermedia contracts"
description: "How Evidence turns a stable FM model and route selection into OpenAPI 3.1, role-scoped API navigation, and workspace delivery artifacts."
tags: [api, openapi, projection, hypermedia, delivery]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-d280e358d43ca72ed4e98a4e
    resource: repo://apps/docs/en/libraries/evidence-api.md
  - id: openwiki-source-a965c9157c2ae7565de28ee8
    resource: repo://docs/api-projection.md
  - id: openwiki-source-bece5240a3decff261a0e060
    resource: repo://libs/evidence-api/src/hypermedia/weaver.ts
  - id: openwiki-source-6aa1e4535d59378eac1400e6
    resource: repo://libs/evidence-api/src/model/modelIndex.ts
  - id: openwiki-source-3ff920acca6046b36bfb203f
    resource: repo://libs/evidence-api/src/openapi/contractBuilder.ts
  - id: openwiki-source-f99a8ad205e191b6e17d7c5b
    resource: repo://libs/evidence-api/src/projection/topology.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# API projection and hypermedia contracts

`@evidence/api` projects the domain model into routes, logical topology, HAL and a self-contained OpenAPI 3.1 contract. Browser consumers use `@evidence/api/delivery`; the root includes disk operations. The acceptance package owns HTTP execution and contract comparison.

## From model to operation

Model loading distinguishes invalid or stale FM evidence from an unstable source read. The former produces validation or freshness gaps; a concurrent edit during disk loading returns `SOURCE_CHANGED` without an index.

The model supplies candidate addresses. Domain and fulfillment steps activate operations; `operationUses` ties them to story, scene, step, role and scope. Narrative alone grants nothing. A necessary detail read can provide an ETag, verify a fixture or follow a handoff without creating a story file.

Declare `read` and `list` explicitly, with `targetRef` for an item and `parentRef` for a nested list. Check ownership and entitlements against the authenticated caller and target. A protected view cannot reuse public access or caching. Conflicting permissions for a scope block publication.

Domain resource reads and aggregate writes have different prerequisites. Writes require aggregate ownership, roots, parentage and role grants. Channel entrances can be anchored under a participant. Context services describe logical ownership with `routePrefixes` and exact `routes`, not deployment prefixes.

## Navigate the wire contract

Start at `GET /` and follow `service-desc` to `/openapi.json`. Request HAL and problem JSON. Show an action only if its relation is present, expand templated links, and recheck role and resource state on POST. A collection POST does not imply a list GET.

Send only caller-owned fields. Creation returns `Location` and HAL `self`; service-owned and derived fields belong in the response.

With `asyncAcceptance: true` a fulfillment request returns 202 and a polling address. Confirmation creates a separate resource with 201. Follow the named `ev:result` link on the request, using a role bound to the result contract. The server checks the instance association.

```mermaid
flowchart TD
    S[Domain or fulfillment step] --> U[Operation uses and required reads]
    U --> P{Projection valid?}
    P -->|No| B[Report diagnostics and retain last valid output]
    P -->|Yes| O[OpenAPI and business maps]
    O --> V[Verify published bytes]
    O --> H[Run HTTP acceptance against a service]
```
Projection, file verification and HTTP acceptance answer different questions.

## Release artifacts

`evidence export --openapi` writes `.evidence/delivery/release/openapi.json` alongside the interaction map and topology. Follow capability-card JSON Pointers from `.evidence/INDEX.md`. `export --verify` checks publication; `evidence test --target "$TEST_URL"` checks a running service. A blocked sync preserves the last release, so its presence alone is not evidence of freshness.

See [delivery and contract diff](./delivery-routes-and-diff.md), [FM language](../language/fm-dsl.md), and [CLI governance](../workflows/cli-governance.md).
