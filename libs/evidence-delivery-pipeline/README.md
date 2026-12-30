# evidence-delivery-pipeline

Node-only workspace delivery orchestration. Composes OpenAPI releases and
acceptance suites, resolves workspace settings, and plans, verifies, or
atomically commits outputs. Also owns workspace scaffolding, navigation
metadata, and managed GitHub workflow generation. Used by CLI and desktop
services; renderers use `evidence-acceptance-compiler` instead.

The standard publication includes compact acceptance and implementation plans.
`delivery.docs` selects offline Scalar assets and `delivery.bruno` selects the
Bruno collection and its mapping. Both are off by default. For one-off export
and verification flags, see the [CLI reference](../../apps/docs/en/reference/cli.md#export).
