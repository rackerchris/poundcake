---
name: poundcake-security-contracts
description: Apply PoundCake's database access, authentication, RBAC, credential ownership, and user-facing reporting contracts. Use when reviewing or changing API routes, service identities, credentials, sessions, grants, persistence, migrations, or UI and CLI status views.
---

# PoundCake security contracts

Read sections 2, 3, 4, and 7 of [PoundCake Contracts](../../../docs/CONTRACTS.md) and the relevant parts of [AUTH_RBAC.md](../../../docs/AUTH_RBAC.md).

- For every guarded endpoint, check its exact method and path in the [route inventory](../../../api/services/route_surface_contract.py), minimum role, route classification, and explicit service allowlist. Test rejected identities and neighboring paths alongside valid requests. A registered identity proves who called. Route policy and object authorization decide what the caller may do.
- Keep human sessions, internal HMAC, and Alertmanager bearer credentials in their assigned audiences. Internal HMAC uses `poundcake_control_plane`, a registered and enabled service identity, signed method/path/body/timestamp, and nonce replay protection for mutations. Treat service policy as specific to the principal. Provider adapters receive no inbound workflow authority by default.
- Keep internal HMAC provisioning with [Service Identity Manager](../../../api/services/service_identity.py) and adapter credentials with [Credential Manager](../../../api/services/credential_manager.py). Preserve encrypted storage, ownership of each lifecycle, service-scoped reads, secret redaction, and explicit opt-in for public adapter reads.
- Use the [database access boundary](../../../api/services/database_access.py) and named principals with their required capabilities. Adapter data operations go through [plugin operations](../../../api/services/plugin_operations.py). Keep raw application sessions at their boundary and plugin manifests free of database grants. Check MariaDB grants and migration identity for persistence changes.
- Use typed configuration, status, and runtime schemas. Keep UI and CLI observed-state reads on reporting surfaces, and keep raw alert context, provider execution data, claim metadata and credentials out of new reporting projections. Preserve redaction on admin execution history. Match UI validation and CLI behavior to the API.

Check [route and schema guardrails](../../../tests/test_control_plane_contract.py), [auth integration](../../../tests/test_auth_integration.py), [HMAC](../../../tests/test_internal_hmac_auth.py), [webhook auth](../../../tests/test_webhook_auth.py), [database access](../../../tests/test_database_access.py), [adapter DB isolation](../../../tests/test_adapter_db_boundary.py), [service identity](../../../tests/test_service_identity.py), [deployment security](../../../tests/test_deployment_security.py), and [CLI parity](../../../tests/test_cli_contract_parity.py) as relevant.
