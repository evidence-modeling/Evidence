---
title: Build Your First Model in 15 Minutes
description: Draft a model with a bounded modeling task, check a CEL derivation, export OpenAPI 3.1 and verify a test service.
docType: guide
nxProjects:
  - cli
  - desktop
nxTargets:
  - cli:build
covers:
  - apps/cli/src/commands/check.ts
  - apps/cli/src/commands/export.ts
---

# Build Your First Model in 15 Minutes

<script setup>
import DemoFilm from '../../.vitepress/theme/DemoFilm.vue'
</script>

Start with a piece of business material, check the draft and a CEL-derived amount, then export OpenAPI 3.1 and verify your service.

## Prerequisites

- Start the desktop workbench. For natural-language tasks, configure a cloud model or local endpoint such as Ollama (`Cmd/Ctrl+,`). See [Configure AI & MCP](../how-to/ai-and-mcp).
- An empty writable directory for your project workspace.
- For the final step, a test backend implementing the exported contract.

## Step 1: Open a project and describe the agreement

Create a blank project to draft from your own material. To follow along without AI, open the procurement workspace from the [example index](./examples). Templates work offline. Its role assignments, amounts and deadlines are examples, not your terms.

> A buyer orders three items at ¥15 each. The system calculates the total. After payment, the buyer requests delivery. The supplier must deliver all items within 72 hours of that request and provide a dispatch note. Invoicing requires both payment and delivery receipts.

Enter the text in a blank project and choose **生成第一版故事**. Once you have a story, use **先讨论** for a read-only question: “Which records prove payment and delivery? When does the deadline start?” For a manual correction, choose **这里不对** on the card, preview and authorize that save. For an AI edit, select **提出修改** separately and send the intended scope. Protected changes still need approval. See [Tell and revise a story](../how-to/ingestion-and-progressive-modeling).

## Step 2: Verify the derivation and the example

1. Select the delivery request. Ask which event starts the 72-hour window and which receipt proves timely completion. Open the sources and compare them with the agreed terms.
2. In the Business Glossary (`Cmd/Ctrl+1`), look up `total_amount_minor`. It must come from the CEL rule `quantity * unit_price_minor`, with no conflicting caller input. A quoted order must use the agreed quotation terms. See [Server-Side CEL & Capability Outputs](../how-to/cel-derivation).
3. Select the direct-order example in **故事导航** and choose **验证流程**. Three items should total 4,500 minor units. Check the step result under **查看依据**. Try **还有其他情况 → 凭证缺失** to see whether invoicing can proceed without proof of payment. Missing examples and incomplete runs are not passes. Check Delivery Center (`Cmd/Ctrl+E`) separately for publication blockers, routes and examples.

## Step 3: Export Contracts and Hand Off to Implementers

Install the CLI and point `MODEL_DIR` at the project you just saved.

```sh
MODEL_DIR="/path/to/commodity-order"
evidence check --workspace "$MODEL_DIR"
evidence export --workspace "$MODEL_DIR"
evidence export --workspace "$MODEL_DIR" --verify
```

To compare with a complete model, open the procurement workspace from the [example index](./examples) and point `MODEL_DIR` at its root.

Hand the generated index and slice artifacts (rather than a long natural-language spec) to your frontend/backend team or coding agent:

- Follow `tasks.md` from `.evidence/INDEX.md` to pick up a client, service or verification task, then follow its card and `interactions.md` links. The manifest indexes individual cards.
- `.evidence/delivery/release/openapi.json` provides the self-contained OpenAPI 3.1 contract for code generation. After `evidence export --docs`, open `.evidence/delivery/docs/index.html` with its Scalar assets to browse offline.
- `.evidence/acceptance/evidence-acceptance.json` holds the compact plan for `evidence test`. Use `evidence inspect-plan --summary` for counts and `.evidence/delivery/implementation/triage.json` for failures. For replay, run `evidence export --bruno`; use `--all` for both extras. Repeat the export options when verifying.

Prompt your coding agent clearly:

> _"Open `tasks.md` from `.evidence/INDEX.md` and read the card for the specified occurrence. Compute `total_amount_minor` server-side and verify rejection of overrides. Have the client submit the allowed fields for that scenario. Verify the service with `evidence test`. Write frontend tests for the role and its HAL actions in the product repository."_

See [Driving AI Coding with Evidence](../how-to/ai-coding-workflow) for detailed context slicing patterns.

## Step 4: Verify Your Running Test Service

Start your service against a clean test ledger, provide local test subject profiles when strict ownership is enabled (`EVIDENCE_ACCEPTANCE_AUTH_PROFILES` or `--auth-profiles`), and run:

```sh
TEST_URL=http://127.0.0.1:8080
evidence test --workspace "$MODEL_DIR" --target "$TEST_URL" --verbose
```

If any step fails, check `.evidence/delivery/implementation/triage.json` and the first failing step's HTTP status, response shape, or assertion — such as returning `422 input.forbiddenField` when a client attempts to supply `total_amount_minor`, or returning valid HAL `_links` and `Location` headers. You can also press `Shift+D` in the desktop workbench to debug steps in place against your backend. See [The Three Independent Gates](../concepts/three-gates).

<span id="walkthrough-·-drafting-and-reviewing-three-documents"></span>

## How do the two signing paths differ?

This earlier recording demonstrates the business example, not the current task controls.

<DemoFilm scene="draft-review" title="Draft a purchase and review the assumptions">
  The direct order totals 3 × 1,500 = 4,500 minor units. Check the delivery request time and the deadline 72 hours later, then review the assumptions proposed by the AI.
</DemoFilm>

In the reference project `commodity-rfp`, `order-from-quotation` signs a separate order for 12 × 1,250 = 15,000 minor units. The server calculates totals on both paths.
