---
title: Domain Storytelling & Fulfillment Modeling in Practice
description: Distinguish Domain Storytelling from the three story types, and use Xiqiao Classroom to review scenes, instance bindings, system responsibilities, and acceptance.
docType: concept
---

# Domain Storytelling & Fulfillment Modeling in Practice

**Domain Storytelling is a workshop method.** Work with stakeholders to explain who did what to which object, why, and with what result. The method does not limit the scope of a story or prescribe an API. A **domain system story** is one specific kind of story: it shows how a domain context handles the resources it owns. For a scenario that crosses systems, use a business story to organize the account, then apply [Fulfillment Modeling](./fulfillment-101) to examine contractual evidence, responsibilities, and remedies.

## What Each Story Owns

| Story                                        | Question                                                   | Steps and boundaries                                                                                                                                                                                               |
| -------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Business story `business_story`              | What did the participants experience?                      | Arranges plain narration and instances of system stories in scenes. Does not operate resources, issue evidence, or activate interfaces directly.                                                                   |
| Domain system story `domain_story`           | How does one domain system manage its resources?           | Anchored in one domain context and aggregate root. Specifies `create`, `read` (one), `list`, `update` (partial), `replace` (whole), or `delete` where needed. An entity does not imply the full set of operations. |
| Fulfillment system story `fulfillment_story` | Who issued or consulted which evidence, and on what basis? | Anchored in one fulfillment context. Specifies `issue`, `read` (one), or `list`. Never edits or deletes historical evidence; compensation is a new record.                                                         |

A system step names the acting role, operation, concrete resource or evidence, and expected result. Write `activity` in business language, such as “The platform grants Lin reading access to this column,” not as an HTTP method, a path, or an inferred permission. A business story can be marked `simulation` or `record`. This describes where it came from, not whether it is authenticated or has passed acceptance.

## Scenes, Reading Sections, and Instances

**A scene is a unit of composition; a section is a unit of reading.** A scene can be plain narration, such as “Lin likes the material and decides to buy,” without a fabricated document or endpoint. An entire story can be narration. Each scene that references a system story has its own instance `id`, even when several scenes use the same `storyRef`. Consecutive scenes can share a `sectionId`; identical titles alone do not put them in the same section.

Bind every input the referenced story declares to a matching type, using `input.<name>` or a preceding scene's output `scene-id#step-id`. An output must be a single instance; a `list` result cannot stand in for one. When reusing a story, check inputs, outputs, and permissions against each instance. The same step ID does not identify the same object across scenes. Within a system story, locate objects through inputs or preceding steps; an object cannot be referenced after deletion.

**Narrative order is not a business dependency.** Lin previews the material before buying, but the purchase can use the reader and column supplied independently as inputs. Bind the exact instance when it is needed, and use `basedOn` to name evidence that justifies issuance. A data reference alone does not prove a business condition: a payment record neither proves that the amount was reconciled nor that access was granted.

## Xiqiao Classroom: From Preview to Full Access

This simulated story has six scenes grouped into five reading sections:

| Section               | Scene and system responsibility                                                                                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browse the column     | The content domain lists public columns, shows the introduction and article index, and serves a preview article under its preview policy.                                                                                                                              |
| Decide to buy         | Plain narration: Lin likes the material and decides to buy.                                                                                                                                                                                                            |
| Subscribe and pay     | Fulfillment records a subscription, bill, payment, and delivery request, each with its basis in the chain. The subscription records the agreed price of CNY 39. Lin can view his own subscription.                                                                     |
| Open reading access   | **Grant access** and **issue a receipt** are separate scenes. The access domain grants the right on the platform's authority, using the matching reader, column, payment, and request. Fulfillment then issues a receipt referencing the request and the actual grant. |
| Read the full article | The content domain verifies a valid right for the same reader and column before serving the full article. It checks the grant, not the receipt as a substitute for authorization.                                                                                      |

Browsing and previewing are domain reads, not requests for proposals or offers. Model those documents and their validity periods when a buyer actually solicits a quote or a supplier makes an offer. “Zhang publishes a column” is a separate business story: create the draft, add an article, and publish the column. The purchase story can use an existing column without running the publication story first.

Review the account and handoffs with stakeholders first, then verify each system and the results it passes on. Check that a reader can buy without previewing, that changing the catalog price does not alter agreed orders, that Lin cannot read another person's order, and that a reader cannot grant access. No confirmed payment means no grant, and a failed grant cannot justify a success receipt. If a receipt is issued but the eligible reader still cannot read the full article, the end-to-end acceptance check fails. For missed deadlines, shortfalls, and other exceptions, establish who acts, on what basis, and what evidence proves the remedy. See [interface activation and permissions](./model-to-api-binding) for how to turn these criteria into an interface inventory for review.

## Design Contract and Current Tools

Phase two uses the [three story contracts](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/src/model/storySources.ts) when [reading and writing workspace models](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-model-core/src/adapters/modelSourceFiles.ts). Under `.evidence/model/`, story sources live in `business-stories/`, `domain-stories/`, and `fulfillment-stories/`. A business story can store the replay entry point and bindings in `assembly`; standalone queries use `read` or `list` in a domain or fulfillment system story. The first cross-role evidence still starts only its fulfillment flow, not the entire business experience. See the [DSL reference](../reference/dsl-schema) for fields and the [workspace layout](../reference/workspace-layout) for paths.

The [Xiqiao Classroom design tests](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-schema/tests/story-design) remain test fixtures, and their expected interface inventory is not a published contract. Phase three will rework technical reads and interface projection. Phase two keeps the current publication and acceptance rules and does not change the workbench. Use `evidence check` to validate the workspace model, `evidence story` to inspect existing replays offline, and `evidence test --target "$TEST_URL"` to run exported HTTP acceptance tests against a running service. See [Stories & What-If](../how-to/story-and-whatif).
