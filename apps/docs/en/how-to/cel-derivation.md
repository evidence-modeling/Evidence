---
title: Lock Server-Side Derivation & Capability Outputs
description: Separate input provenance from capability outputs, author CEL derivation rules, and enforce server-computed values with HTTP 422 rejection checks.
docType: how-to
nxProjects:
  - evidence-cel
  - evidence-schema
nxTargets:
  - evidence-cel:test
covers:
  - libs/evidence-cel/src/index.ts
---

# Lock Server-Side Derivation & Capability Outputs

Server-side calculations—such as `quantity * unit_price_minor`, tiered late-delivery penalties, or entitlement expiration timestamps returned by a domain calculator—must never be overridable by an API caller. Evidence enforces this boundary through **field provenance classification**, **CEL rules / capability bindings**, and **explicit negative HTTP acceptance steps**.

## Step 1: Audit Key-Data Provenance & `capability-output`

Press `Cmd/Ctrl+1` to open the **Business Glossary**. Select a document and then a field to see its meaning and source. Turn on **Engineering information** to inspect technical names and CEL expressions. In the model, a `fact` becomes a request input or a result fact based on its evidence type. A `reference` becomes a contract term, a domain source, or preceding evidence based on its target.

| Field source or binding        | Meaning                                                                                          | Exposed in Request Input?                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `request-input`                | External input genuinely supplied by the caller (e.g., `quantity`, `unit_price_minor`).          | Yes                                                                                   |
| `contract-term`                | An agreed term such as quantity or unit price.                                                   | The caller submits the agreed value at signing, including when accepting a quotation. |
| `domain-source`                | Attribute read from a domain context or subject matter record.                                   | No                                                                                    |
| `negotiation-source`           | Attribute captured on a pre-contract `rfp` or `proposal`.                                        | Pre-contract input only                                                               |
| `preceding-evidence`           | A field that references an earlier evidence record. Contracts cannot reference channel evidence. | Check the request schema. A reference alone does not make a field service-owned.      |
| `result-fact`                  | Outcome observed when confirming fulfillment (e.g., actual delivered count, confirmed time).     | Yes (on confirmation endpoint)                                                        |
| `capability-output`            | Output produced by a `role.domain` or `role.third_party` capability operation.                   | **No (stripped from request schema)**                                                 |
| `derived` (`derivedByRuleRef`) | Bound to a `derivation` CEL rule evaluated by the server.                                        | **No (stripped from request schema)**                                                 |

### Choosing Between Inline CEL `derivation` and `capability-output`

- **Use inline CEL `derivation`** for deterministic arithmetic, window deductions, date math, or collection rollups (e.g., `order.quantity * order.unit_price_minor`).
- **Use boundary role `capability-output`** when a calculation belongs to a domain engine or external gateway (such as `calculate_entitlement_window` on `role.entitlement-calculator` or `execute_auto_debit` on `role.payment-channel` in `video-vip-membership`). Declare `inputs`, `outputs`, `errors` (`409`/`422`/`502`/`503`), and `idempotency`, link the role to the evidence, and bind the field (`source.kind: "capability-output"`, with `createFromOutput: true` for new attributes).

::: warning Missing Provenance Blocks the API Stage Gate
Key attributes awaiting a provider, capability output, or derivation rule do not stop you from saving `.evidence/model/`, but they keep `isStageGateReady` closed until resolved.
:::

## Step 2: Bind a CEL Derivation Rule

In `commodity-rfp`, search the glossary for `total_amount_minor` on the Commodity Order. **Ask AI** prepares an editable, read-only question. If your model still needs a rule, select that step, choose **编辑模型** in engineering view, then specify the rule and review the change.

> _"Bind `total_amount_minor` to a CEL derivation rule computing `quantity * unit_price_minor` and remove conflicting external input sources."_

Read the procurement model’s rule to check the binding, expression and target. [rule--order-total.json](https://github.com/evidence-modeling/example-commodity-rfp/blob/48bd63d77ef59af2b37171bc6e261b297c7f0557/.evidence/model/rules/rule--order-total.json)

- `bindings.order.ref` binds the CEL variable `order` to the Commodity Order entity UUID.
- `expression` evaluates exact integer minor-unit arithmetic (`order.quantity * order.unit_price_minor`).
- `target` writes the derived result back to `total_amount_minor`.

### Supply inputs, not calculated results

Suppose `quantity` is an integer and `unitPrice` and `total` are CNY amounts. Declare `Derive(order.total, Multiply(order.unitPrice, order.quantity))` in EML and supply only `values: {quantity: 3, unitPrice: CNY(1500)}` in `Create`. Replay computes 4500 cents. Change the quantity to 4 and both replay and acceptance use 6000 cents. Do not put `total` in `values` or ask AI to calculate it separately.

- Add or subtract two integers or two amounts of the same type. `Multiply` scales an integer or amount by an integer. `Divide` requires a nonzero integer divisor. Integer division truncates toward zero; money division must yield whole cents. Agree on a remainder policy before splitting an uneven amount.
- Reserve `expect` for independent checks such as a verified historical invoice. When an input becomes derived or references an upstream field, a story or step marked `provenance: "simulation"` drops the old input without turning it into an assertion. Unmarked samples become assertions. Explicit assertions are never overwritten.
- Aggregate creates, updates and replacements recalculate fields on the written record using its own data and its ancestors. Changing a parent does not rewrite stored children. Supply `asOf` for story steps whose rules require a business clock.

### Add installments through the deadline

When one request allows installments, no single receipt needs to cover the full amount. In the fulfillment completion rule, use integer minor units in one currency. Include receipts confirmed exactly at the deadline:

```cel
confirmations.filter(c, c.confirmed_at <= request.expired_at).map(c, c.paid_minor_units).sum() >= request.requested_minor_units
```

For a request of 100, an initial 40 plus 60 at the deadline settles the balance. If the second receipt arrives one second later, only 40 counts. `sum()` accepts a list of CEL `int` values and returns 0 for an empty list. A non-integer element or a total outside the signed 64-bit range is an evaluation error, not proof of a shortfall.

## Step 3: Verify OpenAPI Stripping & Derived HTTP 422 Checks

Once exported, `total_amount_minor` appears in response payloads and story expectations, never as an accepted request input. To verify that the backend actively rejects tampering without authoring redundant negative steps inside stories, the acceptance compiler automatically derives `input.forbidden_field` flows from positive steps.

Run `evidence inspect-plan --flow direct-order__neg__sign__input-forbidden-field-total_amount_minor` to resolve the derived flow and inspect its override rejection:

- **`inputs`**: submits `quantity: 3`, `unit_price_minor: 1500`, `sku: "cotton-01"`, and an adversarial read-only `total_amount_minor`;
- **`status`**: `422`;
- **`assertions`**: asserts `$.code == "input.forbiddenField"`.

From the workspace root, use the installed CLI to check the publication and run the derived rule check against your test service.

```sh
evidence export --verify
evidence test --rule input.forbidden_field --target "$TEST_URL"
```

Domain rule rejections (such as eligibility or ceiling checks) are declared via `counterexamples` on rules. Both `derivedByRuleRef` and `capability-output` attributes are omitted from caller request inputs (and capability-backed endpoints document capability errors such as `502`/`503`). If the test backend accepts client overrides or ignores capability error contracts (filterable with `--rule capability.error`), the acceptance runner fails immediately at that step. See [DSL & JSON Schemas](../reference/dsl-schema) for all rule kinds and capability options.
