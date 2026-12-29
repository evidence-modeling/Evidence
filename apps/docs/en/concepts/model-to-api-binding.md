---
title: From Ubiquitous Language and Domain Models to RESTful APIs
description: Identify candidate interfaces from domain resources and fulfillment evidence, then use system stories and required dependencies to justify exposure, permissions, and acceptance.
docType: concept
---

# From Ubiquitous Language and Domain Models to RESTful APIs

A business rule says, “Don't close the quarter until the manager issues a review receipt.” If the model records only a `status` field and the API lets callers change it directly, the model cannot substantiate that rule. Model the review receipt as immutable evidence, declare it as a prerequisite for closing the quarter, then check that the API preserves the boundary. Domain resources have their own read and write rules. Immutable fulfillment evidence does not make every resource create/read-only, and a domain entity does not imply full CRUD exposure.

## Candidates, Activation, and Required Dependencies

These are the target rules for API review. The three story source types are in use, but publication still uses the [current projection](#current-publication-and-verification).

| Category                | Basis                                                                                                                                                                                                                                                                                                                  |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Candidate operation** | The model defines resource ownership, the aggregate boundary, valid operations, and addressing. A candidate is a possible contract shape, not an exposed endpoint.                                                                                                                                                     |
| **Story activation**    | A concrete operation in a domain or fulfillment system story directly justifies exposure. Record the method, path, role, applicable conditions, and source scene instance and step. Retain all distinct grounds for the same method and path. Narration, entity existence, and display order do not activate anything. |
| **Required dependency** | A technical call genuinely needed to complete an active operation. Record what triggers it, why it is needed, and which roles and resources it can touch. Expose only the scope that the triggering step needs. Do not add GETs, HAL discovery, or polling by convention.                                              |

In Xiqiao Classroom, Lin viewing the introduction justifies the public read `GET /columns/{columnId}`. When Zhang publishes a column with `PATCH /columns/{columnId}`, the author must first obtain its strong `ETag`. The same GET therefore has a separate required dependency: the author can obtain the `ETag` only for their own draft. This neither makes drafts public nor activates reads of other resources for authors. No story calls for replacing or deleting a column, so its resource definition should not expose `PUT` or `DELETE` automatically.

## Query Permissions and Instance Isolation

- **Public (`public`)** means only public representations, such as introductions and article indexes. **Own (`own`)** restricts detail and collection results by identity and resource ownership verified by the service. **Authorized (`authorized`)** requires the policy for that operation and resource, such as preview eligibility or a valid entitlement for the same reader and column. A role alone does not grant access to every instance.
- Preview and full-article reads can share `GET /articles/{articleId}` while retaining different resource policies. `GET /subscriptions/{subscriptionId}` lets readers see only their own subscriptions; changing the ID does not grant access. Declared query parameters such as filters or sorting do not confer authority, and a caller cannot self-authorize by providing a `readerId`, an `entitlementRef`, or a receipt. Missing permission conditions must not broaden list results.
- Compare grants and denials for the same operation under the same conditions. A public introduction and an author's read of their own draft are not conflicting by themselves. Block unresolved or genuinely conflicting permissions rather than guessing or taking the union. When a story is reused, check the object bound in each scene instance; a shared step name does not imply shared privileges.

## Acceptance, Conflicts, and Retirement

Review both what a call is allowed to do and why it exists. Check that each operation has a traceable source and each technical dependency serves its named trigger. Verify that unwarranted writes are absent, and that wrong-instance and unauthorized reads are rejected. If grounds for the same method and path imply incompatible ownership or contract shapes, resolve the conflict rather than silently overwriting one with another.

When a source is removed or revised, review both exposure and permissions. If valid grounds remain, withdraw only the conditions that lost their justification. When the last story activation or required dependency is gone, the operation drops out of the target inventory. Review the contract diff and effect on consumers before retirement; do not delete previously issued evidence. The repository's [story design contract tests](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-schema/tests/story-design) hold Xiqiao Classroom's expected interface inventory and counterexamples for inspection by scene and step. They do not run the production projection.

## Current Publication and Verification

Phase two switches the [three story source formats](../reference/workspace-layout), not the API activation rules. The [current delivery pipeline](https://github.com/evidence-modeling/Evidence/blob/main/libs/evidence-delivery-pipeline/src/renderDeliverables.ts) still generates OpenAPI 3.1, HAL, and acceptance plans from the existing model index. It does not read the design tests or substitute their inventory for its publication rules. A business scene or a new `read` or `list` declaration is not by itself proof that an operation was published or passed HTTP acceptance. Phase three will separate required technical reads from business queries and rework projection around story activation. This source change does not redesign the workbench.

The [current projection](../architecture/api-projection) explains aggregate-root URIs, HAL links, and field provenance. For example, `POST` requests take caller-owned fields, not server timestamps or derived amounts.

Review the model alongside the [managed deliverables](../reference/workspace-layout). Use `evidence export` to generate them, `evidence export --verify` to check that they are current offline, and `evidence diff` to review contract changes. Use `evidence test --target "$TEST_URL"` against a running service to verify HTTP behavior, not just file consistency.

- [The three story types, composition, and system handoffs](./domain-storytelling-and-fm)
- [Fulfillment Modeling & `plays_role`](./fulfillment-101)
