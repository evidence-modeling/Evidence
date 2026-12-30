---
type: concept
title: "Key data, derivation and provenance"
description: "How Evidence tracks business field providers, key-data decisions, and CEL lineage."
tags: [key-data, lineage, provenance, cel, model]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-50653d85dd136bcea03c759a
    resource: repo://apps/desktop/README.md
  - id: openwiki-source-5e48067bb8db65f7cc86af58
    resource: repo://apps/docs/en/reference/dsl-schema.md
  - id: openwiki-source-b0e375f7daff08ad608bc15f
    resource: repo://libs/evidence-model-core/src/diagnostics/sensorReport.ts
  - id: openwiki-source-3eab2ef500227664eb92f072
    resource: repo://libs/evidence-model-core/src/keyData/attributeSources.ts
  - id: openwiki-source-affb6c00c48ce99fa8d2ada0
    resource: repo://libs/evidence-model-core/src/keyData/keyDataLedger.ts
  - id: openwiki-source-d79576209880d3c54df7e996
    resource: repo://libs/evidence-model-core/src/keyData/keyDataSource.ts
  - id: openwiki-source-94d8041b675559a722964cce
    resource: repo://libs/evidence-model-core/src/validation/traceability.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# Key data, derivation and provenance

`buildKeyDataLedger` includes only attributes explicitly marked `keyData: true`. It preserves document order and counts entries by source. The decision list and derived list are projections of those same rows, not independent stores.

## Determine the provider

An attribute cannot declare both `source` and `derivedByRuleRef`. A fact is established by a request, confirmation or other evidence. A reference names a compatible entity field. A capability output names a role, operation and output.

Check `ATTRIBUTE_SOURCE_UNVERIFIED` before trusting a declaration. An ambiguous provider or repeated field can produce this advisory. The ledger treats the row as `needs-decision` and suppresses unverified providers and derivation details.

Derivations take precedence in classification, then capability outputs. A reference to a contract provides a contract term; a domain participant provides a domain source; other references point to preceding evidence. Contract, participant and negotiation fields also have category defaults.

A source-free evidence field with a time role is handled before the category fallback. On a request it counts as request input; on a contract it is a term; otherwise it is a result fact. Without a qualifying source or time role, ordinary request and confirmation fields still need a decision.

A derived row records the rule ID, expression and binding providers. A reference row identifies its provider field, while a capability row records the role, operation and output. Only `needs-decision` contributes to the outstanding decision list.

## Trace the calculation

Lineage connects attribute reads to derivation targets and adds explicit reference edges. Dynamic attribute indices cannot identify a static field. Both directions of the field-to-rule declaration must agree, and cycles are reported as closed paths.

To investigate a result in the desktop, open its receipt to see rehearsal inputs, follow earlier evidence, then expand the field in engineering view for its source locks and CEL rules.

## Readiness

The sensor report counts all owed decisions while limiting displayed warnings. Readiness requires a passing gate, no decisions owed, no blockers and, when present, an API summary with neither uncovered entities nor breaking changes.

See [FM language](./fm-dsl.md), [sensors](../agents/sensor-orchestration.md) and [canvas inspector](../desktop/canvas-and-inspector.md).
