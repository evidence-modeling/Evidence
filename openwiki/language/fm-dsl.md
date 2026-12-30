---
type: reference
title: "FM modeling language and static validation"
description: "The strict model document, business entity and relationship vocabulary, rule triggers, story dependencies and shared Zod validation in Evidence."
tags: [fm-dsl, schema, zod, validation, cel]
verified:
  - by: openwiki/0.10.1
    at: 2026-12-30T10:41:30.475Z
sources:
  - id: openwiki-source-5e48067bb8db65f7cc86af58
    resource: repo://apps/docs/en/reference/dsl-schema.md
  - id: openwiki-source-18fab4844d8695b257bd644b
    resource: repo://docs/workspace-layout.md
  - id: openwiki-source-87db2f2b208e52c271a979b0
    resource: repo://libs/evidence-model-core/src/validation/strictValidate.ts
  - id: openwiki-source-ebae7169c4c86b4368b9d4c7
    resource: repo://libs/evidence-schema/src/model/document.ts
  - id: openwiki-source-823d5214e3ddec6c6a6ed327
    resource: repo://libs/evidence-schema/src/model/storySources.ts
  - id: openwiki-source-f4778c4fdc29d9998fa3b25d
    resource: repo://libs/evidence-schema/src/primitives/valueTypes.ts
generated: { by: "pi", at: "2026-12-30T10:41:30.475Z" }
---

# FM modeling language and static validation

The strict `fm_model` manifest declares a model ID, name, CEL rule language and `entryContextRefs`, with an optional description. The document combines entities, relationships and rules with story projections and optional authored business and domain stories. Journeys default to an empty array.

## Entities and relationships

An entity has a permanent UUID and a unique business key. Contexts are contract, pre-contract or domain boundaries. Participants are parties or things. Roles express responsibilities inside a Context; evidence represents inquiries, proposals, contracts, requests, confirmations and other facts.

In a pre-contract channel, later RFPs and proposals reference an opposite-kind predecessor without cycles. Only a terminal proposal can `signs` a contract. A terminal RFP cannot. Signing takes agreed terms by value. `plays_role` connects a party to a party role or evidence to an evidence role; it carries no endpoint cardinality.

## CEL and negative examples

FM supports 16 value types, including decimal, money, enum, ID, list, map and dynamic alongside CEL scalars.

The six rule kinds are derivation, precondition, invariant, eligibility, completion and breach. A derivation targets an entity attribute. Bindings can supply one entity, a collection or typed values.

A counterexample names a positive step and overrides business inputs. By default replay stops just before the target. With `basedOn` it stops after the last cited step in story order, then attempts the target. The rule determines the failure: eligibility gives 422 `guard.rejected`, precondition 409 `guard.rejected`, invariant 409 `invariant.violated`.

## Three authored story types

Business stories order narrative, domain and fulfillment scenes. Narrative adds text. A linked scene binds inputs to story inputs or earlier type-compatible single outputs, never lists. The assembly names the entry point, prerequisites and role providers.

Domain stories create, update, replace or delete aggregate resources. Fulfillment stories issue evidence; a fork cuts off that instance at its anchor. Either story can explicitly `read` or `list`. Each query specifies public, own or authorized scope; read and list grants are independent.

`strictValidateDomainModel` first parses syntax. For continuable failures it also collects graph issues, then maps and deduplicates them. On valid syntax, refinement collects errors separately from notices. Schema syntax belongs to `schema`; semantic validation belongs to `model-core`.

See [source formats](../model/source-formats.md), [key-data provenance](./key-data-and-provenance.md) and [FM checks and simulation](../model/checks-and-simulation.md).
