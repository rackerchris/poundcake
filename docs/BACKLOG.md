# Backlog

## Adapter and plugin work

The [service-plugin contract](SERVICE_PLUGIN_CONTRACT.md) defines supported
tier approval. Kubernetes remains the highest-priority adapter.

- **Kubernetes** · Extend live coverage beyond
  [pod action](../tests/run_k8s_pod_action_e2e.sh) and
  [node triage in StackStorm workflows](../tests/run_stackstorm_workflow_remediation_e2e.sh).
  Cover representative storage, endpoint, and certificate diagnostics and
  verify reader status and admin execution history against the same order.
  Define the RBAC review, e2e coverage, and operator guidance required for each
  mutation before supported-tier promotion.
- **StackStorm** · The [lab install and key import](plugins/stackstorm.md#install-stackstorm-and-connect-poundcake)
  and live [action](../tests/run_stackstorm_action_e2e.sh) and
  [workflow](../tests/run_stackstorm_workflow_remediation_e2e.sh) harnesses
  exist. Add a live scenario that imports the credential, runs PoundCake-owned
  content sync, and executes a workflow imported by that sync.
- **Alertmanager** · Add live coverage for silence sync and inspection against
  authenticated and degraded remotes. Review supported-tier readiness with
  the current narrow scope.
- **Prometheus** · Add live `alert_evidence` coverage. Existing harnesses cover
  [Genestack sync and rule publication](../tests/run_genestack_content_sync_k8s_e2e.sh)
  and the [managed rule edit and reload workflow](../tests/run_prometheus_rule_reload_order_e2e.sh).
  Define promotion criteria for helper stability and monitoring rule ownership.
- **GitHub and Git** · Add live authenticated write coverage for GitHub
  commits and pull requests, plus private repository authentication and writes
  through Git. Include Git's GitHub pull-request delegation path.
- **Bakery** · Move the remaining ticket lifecycle decisions to Bakery.
  PoundCake's adapter still chooses how to reuse or reopen tickets. Pass stable
  alert and order correlation and communication intent to Bakery so it can
  choose when to create, comment, reopen, update, or close provider records.

## Genestack alert recipe maturity

- Track each managed alert family's maturity as `native_remediation`,
  `workflow_remediation`, `evidence_only`, `manual_review`, or `adapter_gap`.
  [Remediation profiles](../api/plugins/genestack_monitoring/remediation_profiles.py)
  already select capabilities and fall back to operator review. Extend native
  mappings where alert labels identify exact targets and the adapter can make
  a scoped decision.
- Use the existing [Kubernetes diagnostics](plugins/k8s.md#enabled-behavior)
  for more eligible alert families. Keep StackStorm for pack-owned multi-step
  workflows. Evaluate RabbitMQ, OpenStack, MariaDB, and node or hardware
  adapters when repeated review workflows have a stable capability to extract.

## Credential and deployment hardening

- Transition internal service authentication to asymmetric per-service signing
  with worker-held private keys and API-held public keys. Move worker signing
  material from the application database to Kubernetes Secrets or an external
  secret manager once bootstrap supports that lifecycle.
- Add startup or deployment checks for effective MariaDB grants. The
  [deployment guardrails](../tests/test_deployment_security.py) inspect the
  declared grants. Verify actual deployments reject worker reads of the base
  service identity credential table and readonly access to credential tables.
- Add encryption-key rotation for persisted ciphertexts with separately
  managed adapter and service identity key domains. Cover mixed-key reads
  during rollout and retry or recovery from partial rotation.
- Finish migrating production Helm provider connection values to the
  [operator-managed plugin configuration](../api/api/plugins.py) and admin
  credential surfaces. Persisted configuration exists; StackStorm and Bakery
  connection values and the legacy Git settings remain in Helm.

## Auth entrypoint rate limits

- Add public auth throttling to `POST /api/v1/auth/login`,
  `POST /api/v1/auth/device/poll`, and `GET /api/v1/auth/oidc/callback`.
  PoundCake already has [rate-limit infrastructure](../api/core/rate_limit.py);
  the three [auth handlers](../api/api/auth.py) have no route-specific limits.
  Cover legitimate device polling and independent client budgets.

## E2E harness portability

- Remove the hardcoded `CAKECTL` override in
  [the dummy runner](../tests/run_e2e.sh) so the shared executable discovery
  works outside the original checkout. Resolve `API_ROOT_URL`, `CAKECTL_URL`,
  and `API_URL` consistently across readiness, authentication, and requests.
  Extend the [shell harness guardrail](../tests/test_e2e_harness_contract.py) to
  exercise those overrides.

## Structured operator diffs

- Add field-aware before and after views for communication routes, recipe
  steps, and plugin configuration. Existing UI reviews and
  [CLI dry-run previews](../cli/commands/common.py) provide a starting point.
  Show additions, removals, and edits and keep secret and provider metadata
  redacted.
- Share diff behavior across mutation surfaces within each client. Verify the
  UI and `cakectl` dry-run previews convey the same summary, changes, consequences,
  immediate effect, and verification guidance within existing role boundaries.
