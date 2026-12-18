# Bootstrap Ingredients

Dishwasher registers ingredient templates from enabled plugin manifests through
`POST /api/v1/internal/service-registry/ingredients/bulk`. To provide a new
capability, declare its template in the plugin manifest. Recipe authors select
an existing immutable template and supply values within its payload schema.
See the [service plugin contract](../../../docs/SERVICE_PLUGIN_CONTRACT.md#templates-and-runtime-rows).
