---
type: architecture
title: "Business canvas and object inspector"
description: "How Evidence computes domain layouts, renders the React Flow viewport, attaches diagnostics, and presents field lineage and story-specific API behavior."
tags: [desktop, canvas, inspector, react-flow, fulfillment]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-d0bd3eb66707b8f23b52198c
    resource: repo://libs/desktop/feature-canvas/README.md
  - id: openwiki-source-c68ce38a9d309f3c3458aa39
    resource: repo://libs/desktop/feature-delivery/src/model/buildFlowReviewTree.ts
  - id: openwiki-source-c1bb003bf243a466f0e2ffd9
    resource: repo://libs/evidence-canvas-interaction/README.md
  - id: openwiki-source-9ee70d5240554c9ba831c12f
    resource: repo://libs/evidence-canvas-interaction/src/adapter/domainToLayoutTree.ts
  - id: openwiki-source-83718bb983fce0c284abb003
    resource: repo://libs/evidence-canvas-interaction/src/adapter/layoutTreeToGraph.ts
  - id: openwiki-source-0ae760ad3a5c96a106b90cc0
    resource: repo://libs/evidence-canvas-interaction/src/layout/serializable.ts
  - id: openwiki-source-40ed2cf21089af3de30a0699
    resource: repo://libs/evidence-canvas-interaction/src/selection/hoverHighlight.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Business canvas and object inspector

`@evidence/canvas-interaction` computes geometry independently of the rendering lens. Initialize routing once with `await initCanvasRoutingRuntime()` before calling synchronous `computeFulfillmentLayout`. Node loads the packaged WASM; a renderer can supply its emitted URL.

## From graph to viewport

Contexts sit under a synthetic root. Other objects nest by `contextRef`. A draft with missing endpoints can still render the rest of its graph. Empty frames can exist in the layout even though the viewport omits empty shells.

Within a contract or pre-contract, each request shares a row with its exclusive confirmations and proofs. Shared results sit to the right, centered on the cards they cite. Collapsing a contract keeps its signing channels visible. WebCola places domain cards and Context frames; libavoid routes orthogonal edges around cards and separates parallel edges.

Flattening converts local polylines to world coordinates; a missing route at this stage is an error. Serialization carries named geometry, relationship lines and fulfillment pairs rather than domain entities or Maps.

The React viewport receives the document, diagnostic index and live routes and topology. `DevOverlayProvider` adds service boundaries and evolution risks to the existing geometry. Cross-Context relationships are dashed, only `plays_role` has an arrow, and engineering view shows endpoint cardinalities.

## Selection and inspection

Focus highlights immediate neighbors, responsibility links and the local fulfillment chain. Unknown nodes do not dim the graph. Delivery review groups route counterexamples and compiled negative defenses by route.

Drag the background or scroll to pan. Pinch or use Ctrl/Cmd+wheel to zoom at the pointer. Enter or Space selects a focused card; Cmd/Ctrl+click adjusts the selection. Click a relationship to select it or empty canvas to clear.

In engineering view the selection bar supports renaming, endpoint cardinality and navigation to related stories, aggregates and glossary entries. Delete a node from its menu. Delete or Backspace removes a selected relationship only when references permit it; Cmd/Ctrl+Z undoes the edit.

Select a step to open the receipt, follow supporting credentials and inspect the example values behind a calculation. The engineering view connects that evidence to the role, object, method, path and access policy.

See [Story review](../desktop/workspace-surfaces.md), [Renderer state](../desktop/renderer-state.md), [Field provenance](../language/key-data-and-provenance.md).
