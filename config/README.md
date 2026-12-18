# Runtime Config

`bootstrap/ingredients` and `bootstrap/recipes` contain documentation for the
current catalog sources. Dishwasher syncs plugin manifests and registers
ingredient templates through the internal service registry API. Startup jobs
provision plugin metadata, internal service identities, and adapter credentials.

See the [service plugin contract](../docs/SERVICE_PLUGIN_CONTRACT.md) for
catalog ownership and the [database guide](../docs/DATABASE.md#startup-database-flow)
for startup job sequencing.
