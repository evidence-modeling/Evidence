---
title: The Three Independent Gates
description: What static consistency checks, offline story replay, and runtime HTTP black-box acceptance each verify—and why none can replace the others.
docType: concept
---

# The Three Independent Gates

<script setup>
import { withBase } from 'vitepress'
</script>

Conflating static schema validation, story replay, and runtime service verification leads to false confidence. Evidence separates quality verification into **three independent gates**, each answering a distinct question:

<div class="ev-diagram-card">
  <img :src="withBase('/diagrams/three-gates-en.svg')" alt="Evidence Three Independent Gates" />
  <div class="ev-diagram-caption">Each gate proves a distinct layer of correctness and never substitutes for the others</div>
</div>

## Gate Responsibilities

| Gate                                          | Command & Input                                                            | What It Proves                                                                                                                                         | What It Does Not Replace                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **1. Static Consistency & Scope**             | `evidence check [--scope <contextId>]`                                     | References, CEL bindings, key-data sources, and scoped responsibilities are consistent.                                                                | Does **not** execute backend code or verify business acceptance scenarios.                                                         |
| **2. Offline story verification and What-If** | `evidence story verify [id]` / `evidence story simulate <id> --step <ref>` | Verify operations, timing, evidence dependencies and CEL results for a sample. Simulation lists available hypotheses; add `--trigger <id>` to try one. | No HTTP traffic. Narration alone or incomplete execution cannot pass. Exploring a hypothesis does not verify the original example. |
| **3. Black-Box HTTP Acceptance**              | `evidence test --target <url>`                                             | The deployed test service accepts valid requests, rejects invalid overrides (`422` / `409`), follows HAL links, and computes exact outputs.            | Serves as the **external black-box exam** independent of code and prose specs; pair with `export --verify` and `diff`.             |

## Supporting Delivery Checks

- **`evidence export --verify`**: Recomputes OpenAPI 3.1 contracts, acceptance manifests, and managed workflows in memory and checks byte-for-byte parity with committed files.
- **`evidence diff <base> <target>`**: Runs pinned native `oasdiff` across two workspaces or OpenAPI specs to flag breaking changes before merge.

In CI, `evidence verify contract` runs strict model checks, managed-artifact verification, and applicable API compatibility checks. Use `evidence verify acceptance --target <url>` for runtime acceptance. Verification reports capture the executed scope and the verdict. See [CI gates](../how-to/ci-gates).

## Diagnostic Triage Rule

1. **`story verify` passes, `test` fails** → Compare the scopes first. Inspect the first failing HTTP request, status, response body, amount assertions and initial ledger state. Model success cannot establish service behavior.
2. **`story` already shows wrong values or chains** → Open the Business Glossary (`Cmd/Ctrl+1`), select the field and enable Engineering information to check its source and CEL expression. Correct the model, run `export` again, then update the service.
3. **`check` reports missing scope or sources** → Set `responsibleRoleRef`, complete missing field sources, or pair the correct confirmations before expecting API stage gates to open.
