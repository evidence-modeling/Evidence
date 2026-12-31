---
title: Domain Storytelling & Fulfillment Modeling in Practice
description: Use Xiqiao Classroom to trace narration, operations and references in one story, from payment and access rights to HTTP acceptance.
docType: concept
---

# Domain Storytelling & Fulfillment Modeling in Practice

**Domain Storytelling** brings participants together to explain who did what, why, and what happened. [Fulfillment Modeling](./fulfillment-101) adds questions about obligations. Which agreement requires delivery? Who can confirm it? Who acts if it arrives late or falls short? Follow one story to answer these questions without choosing a story category first.

## What goes into a story {#what-each-story-owns}

A story (`type: "story"`) contains ordered `scenes`. Each scene has an `id`, a title, and a list of `steps` that can mix three kinds of content:

| Step `kind` | Purpose                                                                                                         | Xiqiao Classroom example                              |
| ----------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `narrative` | Preserve a statement or an unresolved detail without creating a record or endpoint.                             | Lin thinks it over for two days and decides to buy.   |
| `operation` | Name the actor and object with `actorRef` and `objectRef`. Describe the action in business terms in `activity`. | The platform grants Lin reading access to the column. |
| `reference` | Call another story with `storyRef` and supply its inputs through `bindings`.                                    | Reuse the payment process with this bill.             |

There are four choices for `operation.action`. Use `create` to create a resource or issue evidence, `read` with `cardinality` set to `one` or `many` to retrieve an item or a collection, `update` with `mode` set to `partial` or `full` to amend or replace a resource, and `delete` to remove one. The object and permissions determine what is allowed. Evidence supports issuance and reads only; corrections require new evidence. Story `provenance` can indicate a `simulation` or a `record`. Neither establishes authenticity or a passing service test.

## Scenes, Reading Sections, and Instances

Group steps into scenes by what the participants are doing. Crossing a system boundary does not require a separate story. A scene or an entire story can be narration. Extract a separate story and reference it when you need to reuse or verify a sequence independently.

Step IDs are unique across the story. Give two calls to the same story different reference IDs. Bind each declared input of the called story to a matching `input.<name>` or a previous single-instance output. A collection cannot stand in for one object. Deleted objects cannot be used again. Check each call's actual object and permissions, not just the name of the step it invokes.

**Narrative order is not a business dependency.** Lin previews the material before buying, but the purchase can use the reader and column supplied independently as inputs. Bind the exact instance when it is needed, and use `basedOn` to name evidence that justifies issuance. A data reference alone does not prove a business condition: a payment record neither proves that the amount was reconciled nor that access was granted.

## Xiqiao Classroom: From Preview to Full Access

Here is one way to group Lin’s experience into scenes:

| Scene                 | Actions and system responsibilities                                                                                                                                                                                                                                        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browse the column     | The content domain lists public columns, shows the introduction and article index, and serves a preview article under its preview policy.                                                                                                                                  |
| Decide to buy         | Plain narration: Lin likes the material and decides to buy.                                                                                                                                                                                                                |
| Subscribe and pay     | Fulfillment records a subscription, bill, payment, and delivery request, each with its basis in the chain. The subscription records the agreed price of CNY 39. Lin can view his own subscription.                                                                         |
| Open reading access   | **Grant access** and **issue a receipt** are distinct operations. The access domain grants the right on the platform's authority, using the matching reader, column, payment, and request. Fulfillment then issues a receipt referencing the request and the actual grant. |
| Read the full article | The content domain verifies a valid right for the same reader and column before serving the full article. It checks the grant, not the receipt as a substitute for authorization.                                                                                          |

Browsing and previewing are domain reads, not requests for proposals or offers. Model those documents and their validity periods when a buyer actually solicits a quote or a supplier makes an offer. “Zhang publishes a column” is a separate story: create the draft, add an article, and publish the column. The purchase story can use an existing column without running the publication story first.

Review the account and handoffs with stakeholders first, then verify each system and the results it passes on. Check that a reader can buy without previewing, that changing the catalog price does not alter agreed orders, that Lin cannot read another person's order, and that a reader cannot grant access. No confirmed payment means no grant, and a failed grant cannot justify a success receipt. If a receipt is issued but the eligible reader still cannot read the full article, the end-to-end acceptance check fails. For missed deadlines, shortfalls, and other exceptions, establish who acts, on what basis, and what evidence proves the remedy. See [interface activation and permissions](./model-to-api-binding) for how to turn these criteria into an interface inventory for review.

## Design Contract and Current Tools

The workspace manifest `.evidence/model/model.json` identifies the [story format](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-schema/src/model/unifiedStory.ts) with `storyFormat: 2`. Each story lives in `.evidence/model/stories/story--<slug>.json`. Use `composition` when a rehearsal needs a root and prerequisite bindings. The first cross-role record starts the fulfillment segment, not necessarily the whole experience. See the [DSL reference](../reference/dsl-schema) and [workspace migration](../reference/workspace-layout).

The [Xiqiao Classroom design tests](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-schema/tests/story-design) remain test fixtures, and their expected interface inventory is not a published contract. Acceptance follows the actual input bindings and checks domain state and fulfillment evidence in one flow. Use `evidence check` to validate the workspace model, `evidence story verify <id>` to verify one story offline, and `evidence test --target "$TEST_URL"` to run exported HTTP acceptance tests against a running service. See [Stories & What-If](../how-to/story-and-whatif).
