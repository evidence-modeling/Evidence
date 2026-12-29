---
layout: home
hero:
  name: Evidence
  text: From Business Agreements to HTTP Verification
  tagline: Trace a bill from payment to access. Turn the same business model into OpenAPI 3.1 contracts and HTTP acceptance tests.
  image:
    src: /logo.svg
    alt: Evidence
  actions:
    - theme: alt
      text: Follow a ¥39 payment
      link: '#overview'
    - theme: brand
      text: 5-Minute Quickstart
      link: /en/guide/quickstart
    - theme: alt
      text: Macro Determinism & Control Plane
      link: /en/concepts/ai-coding-paradigm
    - theme: alt
      text: AI Coding Workflow
      link: /en/how-to/ai-coding-workflow
    - theme: alt
      text: Installation & Setup
      link: /en/guide/installation
features:
  - title: Align Roles Around Agreements & Evidence
    details: Stop talking past dashboards, forms, and DB tables. Start with "Agreement → Evidence → Reference & Calculation" using Domain Storytelling and FM—without generating app code.
    link: /en/concepts/domain-storytelling-and-fm
  - title: Canvas AI Conversation
    details: Use the bottom AI input to follow verified sources in read-only mode, or preview a bounded edit and approve the specific high-impact proposal. Inspect the saved result and replay separately.
    link: /en/how-to/ingestion-and-progressive-modeling
  - title: CEL Derivation & Capability Contracts
    details: Evaluate totals, deadlines, and cross-period references via CEL rules or capability outputs; strip derived fields from request inputs and verify HTTP 422 rejections.
    link: /en/how-to/cel-derivation
  - title: Story Replay & What-If Simulation
    details: Check each sentence of a business story against its sources. Inspect domain and fulfillment system operations in engineering view. Replay examples offline and simulate missing evidence or delays.
    link: /en/how-to/story-and-whatif
  - title: OpenAPI 3.1 & Slice-Driven HTTP Acceptance
    details: Export extension-free HAL-only OpenAPI 3.1 (ready for typegen & mocks), .evidence/INDEX.md slice cards, and black-box HTTP acceptance paired with oasdiff and in-place Engineering Lens debugging.
    link: /en/how-to/ai-coding-workflow
  - title: Opt-In OTLP / Langfuse Observability
    details: Disabled by default. Inspect metadata for model requests, tools and task outcomes without exporting business text.
    link: /en/how-to/observability
---

<script setup>
import { withBase } from 'vitepress'
import DemoFilm from '../.vitepress/theme/DemoFilm.vue'
</script>

<span id="desktop-workbench-cli-preview"></span>

This earlier recording shows the business evidence. See the [Canvas AI Conversation](/en/how-to/ingestion-and-progressive-modeling) for the current task controls.

<DemoFilm scene="overview" title="Why is the column still locked after a ¥39 charge?">
  The publisher issues a bill. The subscriber records payment against that bill using the transfer receipt. The publisher checks the amount and the 24-hour deadline before granting the requested access.
</DemoFilm>

[Explore payment, royalties and refunds](/en/guide/examples#subscription) · [Draft a first model with AI](/en/guide/first-model#draft-review)

## End-to-End Modeling & Verification Loop

<div class="ev-diagram-card">
  <img :src="withBase('/diagrams/workflow-en.svg')" alt="Evidence End-to-End Workflow" />
  <div class="ev-diagram-caption">Just as Pencil pairs a UI DSL with screenshot-diff repair, Evidence pairs a formal Schema + React Flow overview with OpenAPI 3.1 and an iterative black-box HTTP test loop.</div>
</div>

Install the CLI and run these commands from a workspace containing `.evidence/model/`, such as a project saved from the desktop’s built-in procurement template. [Installation & Setup](/en/guide/installation)

```sh
evidence --version
evidence check
evidence story
evidence story --system
evidence export
evidence export --verify
```

Browse public repositories and independent results in [Examples and Workflows](/en/guide/examples).
