---
title: evidence-schema Library
description: FM syntax, AST types, JSON Schema generation and validation with model-core.
docType: library
nxProjects:
  - evidence-schema
nxTargets:
  - evidence-schema:build
  - evidence-schema:test
  - evidence-schema:typecheck
  - evidence-schema:lint
covers:
  - libs/evidence-schema/src/index.ts
  - libs/evidence-schema/schemas/*.schema.json
---

# `evidence-schema` Library

`@evidence/schema` defines FM syntax, AST types and value constraints for the desktop, CLI and services. `@evidence/model-core` checks references and relationships across the parsed document.

- **Runtime Boundary**: Zero Node.js or DOM dependencies—safe to import in browsers, Electron renderers, and Node services. Package boundaries forbid importing any upper layer (`onlyDependOnLibsWithTags: []`).
- **Source & Schemas**: [`libs/evidence-schema`](https://github.com/evidence-modeling/Evidence/tree/main/libs/evidence-schema) · ships 10 formal JSON Schema files under `libs/evidence-schema/schemas/*.schema.json`.

Delivery contract owners import `generateContractSchema(kind, schema)` from `@evidence/schema` to generate a JSON Schema with the fixed filename `<kind>.schema.json`. `readContract(schema, input, code)` checks JSON data and structure. `contractSchemaArtifacts(...schemas)` produces filenames and content from the schema IDs.

### Explicit Non-Goals

To keep the bottom contract layer pure and deterministic, this package **deliberately excludes**:

- **Filesystem discovery and atomic persistence**: owned by `evidence-model-io` (`platform:node`).
- **CEL expression evaluation and type checking**: owned by `evidence-cel`.
- **Traceability chains and scope completeness** are owned by `evidence-model-core`; edit operators by `evidence-model-session`.
- **OpenAPI 3.1 projection and HTTP acceptance execution**: owned by `evidence-api` and `evidence-acceptance`.

## 1. Minimal Runnable Loop

The self-contained example below builds a minimal contract context model, runs two-stage static validation, and handles structured validation diagnostics:

```ts
import { createEmptyDomainModel, prettyCanonicalJson } from '@evidence/schema';
import { DomainModelValidationError, assertValidDomainModel, strictValidateDomainModel } from '@evidence/model-core';

const contractContextId = 'c4ba2d7b-cf05-58b9-95e4-d24365c36c34';
const contractEvidenceId = '7a1f3e20-9b44-4c68-8f12-1e3a9d5b6c01';

const model = createEmptyDomainModel({
  id: 'commodity-order',
  name: 'Commodity Order',
  entryContextRefs: [contractContextId],
});

model.entities.push(
  {
    type: 'entity',
    id: contractContextId,
    key: 'context.commodity-order',
    name: 'Commodity Order Context',
    label: '商品采购合同',
    category: 'context',
    kind: 'contract',
  },
  {
    type: 'entity',
    id: contractEvidenceId,
    key: 'evidence.commodity-order-contract',
    name: 'Commodity Order Contract',
    label: '商品采购合同单',
    category: 'evidence',
    kind: 'contract',
    contextRef: contractContextId,
    attributes: [
      {
        name: 'signed_at',
        label: '签约时间',
        meaning: 'Timestamp when the order contract takes legal effect',
        valueType: 'timestamp',
        timeRole: 'occurrence',
        required: true,
        keyData: true,
      },
    ],
  },
);

// 1) Non-throwing validation: ideal for forms and MCP diagnostic responses
const result = strictValidateDomainModel(model);
console.log(result);
// => { valid: true, issues: [] }

// 2) Assertion guard: throws DomainModelValidationError without mutating input
try {
  assertValidDomainModel(model);
  console.log(prettyCanonicalJson(model.manifest));
} catch (err) {
  if (err instanceof DomainModelValidationError) {
    for (const issue of err.issues) {
      console.error(`${issue.path} [${issue.code}]: ${issue.message}`);
    }
  }
}
```

> **Immutability Guarantee**: Neither `strictValidateDomainModel` nor `assertValidDomainModel` normalizes or mutates caller objects. Use the lightweight shape guard `isDomainModelDocumentShape(input)` when you need a fast pre-check before running full validation.

## 2. Common Pitfalls (Do / Don't)

FM static validation encodes core Fulfillment Modeling invariants. These six Do/Don't pairs prevent the most frequent integration and modeling failures:

| Topic                                   | Do                                                                                                                                                                                            | Don't                                                                                                                                           | Enforced Code                                                       |
| :-------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------ |
| **`id` vs. `key`**                      | Use lowercase UUIDs for entities and references to them. Use a unique business `key` for derived routes and filenames. Story, relationship and rule IDs use `DomainIdSchema`.                 | Using a `key` for `objectRef`, an entity UUID for an operation’s instance `targetRef`, or renaming a key without updating story path parameters | `id.invalid`, `key.duplicate`                                       |
| **Evidence playing `role.evidence`**    | Only allow **moment** evidence (`contract`, `fulfillment_confirmation`, `other_evidence`) to connect to `role.evidence` via `plays_role`                                                      | Connect interval evidence (`rfp`, `proposal`, `fulfillment_request`) to `role.evidence`                                                         | `relationship.playsRole.momentOnly`                                 |
| **Canonical `timeRole` attributes**     | Use canonical names (`started_at` / `expired_at` for intervals; `signed_at` / `confirmed_at` / `created_at` for moments) with `valueType: "timestamp"`, `required: true`, and `keyData: true` | Invent custom names (such as `order_time`) on a `timeRole` attribute or omit `timestamp` / `required` / `keyData`                               | `attribute.time.nonCanonicalName`, `attribute.time.notKeyTimestamp` |
| **Mutually exclusive value provenance** | Declare either `source` (direct provenance or `capability-output`) **or** `derivedByRuleRef` pointing to a `derivation` rule for conversions                                                  | Set both `source` and `derivedByRuleRef` on the same attribute, or copy across mismatched `valueType`s without a derivation rule                | `attribute.source`, `attribute.capabilitySource.conflict`           |
| **Segregation of duty in fulfillment**  | Assign distinct `responsibleRoleRef` Party Roles to a `fulfillment_request` and its corresponding `fulfillment_confirmation`                                                                  | Assign the same `role.party` as both requester and self-confirmer                                                                               | `relationship.fulfillment.sameResponsibleRole`                      |
| **Strict AST boundaries**               | Keep only schema-declared fields in AST objects; store canvas coordinates and UI state outside the model source tree                                                                          | Attach ad-hoc UI or custom metadata keys onto `EntityAST`, `RuleAST`, or `manifest`                                                             | `entity.unknownField` (`.strict()`)                                 |

## 3. Core API Quick Reference

Import construction helpers, `DomainModelDocumentSyntaxSchema`, `canonicalStepRef` and value guards from `@evidence/schema`. Import full validation, editor checks and domain queries from `@evidence/model-core`.

### 3.1 Document Construction & Two-Stage Validation

- **Construction & Shape Guards**: `DomainModelManifestSchema`, `createEmptyDomainModel`, `isDomainModelDocumentShape`, `isDomainModelManifest`.
- **Authored stories**: `createEmptyDomainModel` defaults to `storyFormat: 2`, required in workspace manifests. `StorySchema` validates one story; `StoryCatalogSchema` validates an array and unique story IDs. `StoryContentSchema` distinguishes prose, operations and references. `OperationStepSchema` uses `StoryOperationSchema` for the four actions; `resolveOperationSemantics` from `@evidence/model-core` resolves them by target category. See the [DSL example](../reference/dsl-schema).
- **Reading order**: `scenes[].steps[]` determines the order of operations and narration. Add `group` or `annotation` to the relevant step. A `narrative` step can include a structured `activity` for cast substitutions and object references. Opening an older workspace converts `storytelling.activities` and step notes to inline steps; the next save writes the new format.
- **Full Validation**: `DomainModelDocumentSyntaxSchema` (`.strict()` syntax pass), `DomainModelDocumentSchema` (syntax + semantic `superRefine`), `strictValidateDomainModel`, `assertValidDomainModel`, `DomainModelValidationError`.
- **Targeted Pre-Checks (for editors and mutation operators)**: `entityPlacementIssues`, `isAllowedRoleContext`, `validateAttributeSource`, `isAllowedPlaysRoleEndpoints`, `isAllowedReferenceEndpoints`, `isAllowedSignsEndpoints`, `referenceConstraintIssues`, `signingContextsOf`, `ruleTriggerIssues`.

Use `@evidence/model-core` for the derived `IssuanceProgram`, `QueryProgram`, `ResourceProgram` and `CompositionPlan` types. Import `EntityCreationSchema` and `slugifyIdentifier` from `@evidence/model-core/planning`. Use `isGuardRuleKind` from `@evidence/schema` to identify a guard; only consumers that need HTTP status and error codes should import `ruleRejectionContract` from `@evidence/delivery-contracts`.

### 3.2 Pure Read-Only Domain Queries

Every query is side-effect-free so the canvas, inspector, ledger, and gate sensors stay consistent:

- Import lifecycle queries (`lifecycleStageOf`, `evidenceStageOf`) and key data classification (`classifyKeyDataSource`, `isKeyDataDecisionOwed`, `KEY_DATA_SOURCE_LABELS`) from `@evidence/model-core`. For stage order, use `EvidenceStage.ids` from `@evidence/schema`.
- **Domain Hierarchy & Story Lineage**: `domainHierarchy(doc, domainContext)`, `isDomainParticipant`, `storyLineageSteps`, `storyLineageFixtures`, `listStoryWorkObjects`.

### 3.3 Entity Guards & Time Primitives

- **Entity Type Guards**: `isContextEntity`, `isContractContext`, `isEvidenceEntity`, `isContractEntity`, `isFulfillmentRequest`, `isFulfillmentConfirmation`, `isEvidenceMoment`, `isParticipantEntity`, `isRoleEntity`, `isPartyRole`, `isCapabilityRole`, `entitySignature`, `entityKindLabel`.
- **Time Attribute Helpers**: `EVIDENCE_TIME_ATTRIBUTES`, `evidenceTimeRolesOf`, `timeAttributeOf`, `canonicalTimeAttributeName`, `canonicalTimeRoleForName`.

### 3.4 Primitives, Canonical JSON & JSON Pointer

- **Identifiers & Value Types**: `DomainIdSchema`, `EntityIdSchema`, `EntityKeySchema`, `AttributeNameSchema`, `CEL_VARIABLE_PATTERN`, `VALUE_TYPE_NAMES`.
- **Business vocabularies**: Import `EvidenceKind` from `@evidence/schema` as both a TypeScript type and a value. Use `EvidenceKind.ids` for the IDs, `EvidenceKind.labels.contract` for the Chinese label and `EvidenceKind.entries.contract.stage` for the stage. Narrow a value with `EvidenceKind.is(value)` or validate it with `EvidenceKind.schema`. Role, relationship, rule and story kinds follow the same convention.
- Import `JSON_VALUE_SCHEMAS` from `@evidence/schema` instead of `HTTP_VALUE_SCHEMAS`. Use `JSON_VALUE_SCHEMAS.duration.safeParse(value).success` to validate durations.
- Import `workspaceConfigSchema` and `implementationQuerySchema` from `@evidence/delivery-contracts`.
- `prettyCanonicalJson` and `compactCanonicalJson` sort keys for stable hashes and Git diffs. `escapeJsonPointerSegment` and `unescapeJsonPointerSegment` encode and decode JSON Pointer segments.
- Import `JsonPatchSchema` and `JsonPatchOperation` from `@evidence/model-session/contracts` for previews and replay.

### 3.5 External Collaboration Contracts & Published JSON Schemas

- `@evidence/model-session/contracts` provides operator inputs for evidence roleification, flow renaming, growth and tracing, including `RoleifyConfirmationIntentSchema`, `FlowRenameRequestSchema` and `FlowRenameCommitSchema`.

Model manifests reject `sourceDocument` and entities reject `sourceSnippet`. Business fields can still declare sources and derivation rules.

- **Published JSON Schemas** (`libs/evidence-schema/schemas/`): the manifest, entity, relationship, rule, assumption, dispute playback, compiled model, and traceability schemas, plus `story.schema.json` and `story-catalog.schema.json`. `@evidence/model-core` defines the compiled model and traceability schemas, published alongside the eight source contracts. In `compiled-model.schema.json`, `stories` contains the original scenes, not runtime execution indexes. The files are generated by Zod v4’s `z.toJSONSchema()`. Run `pnpm schemas:generate` after changing a contract rather than editing the generated files by hand. Graph semantics, such as reference resolution, remain in `strictValidateDomainModel()`.

## 4. Frequent `ValidationCode` Reference

Each `ValidationIssue` returned by `strictValidateDomainModel` carries `code`, `path`, `message`, and an optional `objectId`:

| `ValidationCode`                                                     | Typical Cause                                                                                                  | How to Fix                                                                                                |
| :------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `id.invalid` / `id.duplicate` / `key.duplicate`                      | Entity `id` is not a lowercase UUID, or an `id`/`key` collides across the model                                | Generate standard lowercase UUIDs for `id` and keep every `key` model-wide unique                         |
| `entity.unknownField`                                                | An entity or nested object contains an undeclared property                                                     | Remove extra properties; keep UI/layout metadata outside model JSON files                                 |
| `entity.contextRef.missing` / `entity.contextRef.forbidden`          | A `participant`/`role` omits a valid `contextRef`, or a `context` declares `contextRef`                        | Point `participant`/`role` to an owning context; omit `contextRef` on `context` entities                  |
| `attribute.time.nonCanonicalName` / `attribute.time.notKeyTimestamp` | A `timeRole` attribute uses a non-canonical name or misses `timestamp + required + keyData`                    | Rename to match `EVIDENCE_TIME_ATTRIBUTES` and set all three flags                                        |
| `attribute.source` / `attribute.capabilitySource.unlinked`           | `source` conflicts with `derivedByRuleRef`, types mismatch, or `capability-output` targets an unlinked role    | Keep only one provenance mechanism; link the capability role via `references` or `callbackRoleRefs` first |
| `relationship.playsRole.momentOnly`                                  | Interval evidence attempts to play a `role.evidence`                                                           | Bind a moment evidence object (such as `fulfillment_confirmation`) to the evidence role instead           |
| `relationship.contractPair`                                          | Two `evidence.contract` entities connect directly                                                              | Bridge contracts across contexts via `plays_role` onto `role.context` or `role.evidence`                  |
| `relationship.fulfillment.sameResponsibleRole`                       | A confirmation shares `responsibleRoleRef` with its request                                                    | Assign distinct `role.party` owners to the request and confirmation                                       |
| `rule.derivation.mismatch` / `rule.derivation.context`               | Derivation rule `target` and attribute `derivedByRuleRef` are out of sync or cross an invalid context boundary | Keep `rule.target` and `derivedByRuleRef` symmetric within the owning context                             |
| `story.fork` / `story.reference`                                     | A `breach_branch` omits a valid `forkedFrom`, or a step references a missing local/parent step                 | Provide `forkedFrom: { storyId, stepId }` and reference inherited steps with `storyId#stepId`             |

## 5. Development & Verification Commands

All build, test, typecheck, and lint tasks for this library are managed as Nx targets:

```sh
pnpm nx build evidence-schema
pnpm nx test evidence-schema
pnpm nx typecheck evidence-schema
pnpm nx lint evidence-schema
```

## Related Reading

- [Module 1: Schema Contracts & Workspace IO](/en/architecture/schema-and-io) — how `evidence-schema` and `evidence-model-io` collaborate at the pipeline boundary.
- [DSL & JSON Schemas](/en/reference/dsl-schema) — on-disk `.evidence/model/` file structure and field semantics.
- [Fulfillment Modeling & `plays_role`](/en/concepts/fulfillment-101) — domain rationale behind moments vs. intervals, responsibility separation, and cross-contract collaboration.
