# PoundCake Operator Guide

## Summary

PoundCake production deployments are Helm based. Operators manage runtime behavior with Helm values files and Kubernetes secrets; application code and local developer workflows stay out of production override files.

This guide covers the PoundCake Helm release. Remote Bakery is deployed as its own Helm release and connected to PoundCake through the `bakery` plugin. See [REMOTE_BAKERY.md](REMOTE_BAKERY.md).

For database modes and startup database behavior, see [DATABASE.md](DATABASE.md).
For auth and internal RBAC behavior, see [AUTH_RBAC.md](AUTH_RBAC.md).
For plugin support tiers and per-plugin requirements, see
[plugins/README.md](plugins/README.md).

## Supported Deployment Model

- The PoundCake chart deploys the API, UI, workers, and supporting infrastructure. StackStorm is a separate Helm release.
- Configure remote Bakery through the plugin configuration and credential contracts.
- Runtime configuration belongs in Helm values files or operator-owned plugin configuration records, depending on the subsystem.
- Sensitive material belongs in Kubernetes secrets, Auth Service configuration,
  Service Identity Manager rows, or Credential Manager-owned adapter credential
  rows depending on the subsystem.
- Plugin health checks and plugin-owned scheduled work enter the normal order workflow.

## Values And Overrides

Recommended operator-managed paths:

- PoundCake overrides: `/etc/poundcake/helm-configs/poundcake/`
- Global overrides: `/etc/poundcake/helm-configs/global_overrides/`
- Shared chart version file: `/etc/poundcake/helm-chart-versions.yaml`

Recommended override layout:

- `00-pull-secret-overrides.yaml`
- `10-main-overrides.yaml`
- `20-auth-overrides.yaml`
- `30-git-sync-overrides.yaml`

The installer builds Helm input in this order:

1. chart defaults from `helm/values.yaml`
2. base overrides when configured
3. sorted files in the global overrides directory
4. sorted files in the PoundCake service override directory
5. explicit extra Helm args

Keep image repositories, tags, digests, gateway settings, auth settings, and StackStorm bootstrap settings in values files. Configure remote Bakery by applying the Bakery bootstrap Secret and setting `bakery.client.*` in the override file. See [REMOTE_BAKERY.md](REMOTE_BAKERY.md).

When browser auth is enabled, set `auth.allowedOrigins` to the explicit UI
origin(s) that should be allowed to call the API. Do not use `["*"]` for
production browser/OIDC deployments.

## Minimum Helm Values

```yaml
gateway:
  enabled: true
  gatewayName: flex-gateway
  gatewayNamespace: envoy-gateway
  hostnames:
    - poundcake.example.com
  listeners:
    api:
      pathPrefix: /api
    ui:
      pathPrefix: /

config:
  enabledPlugins: dummy,k8s,git,github,prometheus,alertmanager,stackstorm,genestack_monitoring

auth:
  allowedOrigins:
    - https://poundcake.example.com
    - https://ui.poundcake.example.com
```

Remote Bakery is optional. When you want PoundCake to register with a remote
Bakery, apply the Secret printed by Bakery's `create-monitor-bootstrap.sh` and
set the client values. Helm appends `bakery` to `enabledPlugins` automatically:

```yaml
bakery:
  client:
    enabled: true
    baseUrl: https://bakery.example.com
    auth:
      existingSecret: bakery-monitor-bootstrap
    # Set only when the minted monitor ID is not <namespace>/<release>.
    # monitor:
    #   id: example-cluster/poundcake
    # Required for Core tickets when routes do not carry an account number.
    # accountNumber: "<core-account-number>"
```

The Plugins UI and `cakectl plugins` manage health, connection settings, and
recovery credentials. They do not replace these Helm values. See
[REMOTE_BAKERY.md](REMOTE_BAKERY.md).

## Feature Toggles

PoundCake behavior is controlled by two layers. Helm values wire a fixed set of
deployment-facing settings into workload environment variables. A larger set of
runtime subsystem toggles are read directly from `POUNDCAKE_*` environment
variables and are not exposed as Helm values; the chart runs them at their
defaults unless you inject the variable on the `poundcake-api` deployment.

### Helm-wired values

| Area | Helm value | Effect |
|---|---|---|
| Plugins | `config.enabledPlugins` | Comma-separated plugin list enabled at bootstrap. `bakery` is appended automatically when `bakery.client.enabled=true`. Default `dummy`. |
| Remote Bakery | `bakery.client.enabled`, `bakery.client.baseUrl`, `bakery.client.auth.existingSecret` | Required to register with a remote Bakery. See [REMOTE_BAKERY.md](REMOTE_BAKERY.md). |
| Bakery Core account | `bakery.client.accountNumber` | Default Rackspace Core account injected when a communication route has none. Helm-only; not a UI/CLI plugin config field. |
| Logging | `config.logLevel` | `POUNDCAKE_LOG_LEVEL` for API/UI/workers. |
| Monitoring | `monitoring.enabled`, `monitoring.prometheus.url`, `monitoring.prometheus.crdNamespace`, `monitoring.alertmanager.url` | Sets `POUNDCAKE_PROMETHEUS_URL`, `POUNDCAKE_PROMETHEUS_CRD_NAMESPACE`, `POUNDCAKE_ALERTMANAGER_URL` when `monitoring.enabled=true`. |
| StackStorm | `stackstorm.url`, `stackstorm.verifySsl` | Sets `POUNDCAKE_STACKSTORM_URL`, `POUNDCAKE_STACKSTORM_VERIFY_SSL` when `stackstorm.url` is set. Helm appends `stackstorm` to `enabledPlugins` automatically when `stackstorm.url` is set. |
| Remote Bakery extras | `bakery.client.monitor.*`, `bakery.config.activeProvider` | Optional monitor metadata and active provider. Monitor ID defaults to `<namespace>/<release>`. |
| Auth | `auth.*` | See [AUTH_RBAC.md](AUTH_RBAC.md). |
| Database | `database.mode`, `database.sharedOperator.*` | See [DATABASE.md](DATABASE.md). |
| Plugin RBAC | `servicePluginRbac.prometheusRules`, `servicePluginRbac.podActions`, `servicePluginRbac.workloadTriage`, `servicePluginRbac.nodeTriage` | Grants the PoundCake service account bounded cluster API access for the k8s/prometheus plugins. |

### Env-only runtime toggles

These are read from `POUNDCAKE_*` environment variables (defaults from
`api/core/config.py`). The Helm chart does not set them, so they run at their
defaults unless you inject the variable.

| Subsystem | Env var(s) | Default(s) |
|---|---|---|
| Suppressions | `POUNDCAKE_SUPPRESSIONS_ENABLED` | `true` |
| Suppression lifecycle | `POUNDCAKE_SUPPRESSION_LIFECYCLE_ENABLED`, `POUNDCAKE_SUPPRESSION_LIFECYCLE_BATCH_LIMIT` | `true`, `25` |
| Watchdog heartbeat | `POUNDCAKE_WATCHDOG_HEARTBEAT_ENABLED`, `POUNDCAKE_WATCHDOG_HEARTBEAT_MISSING_THRESHOLD_SECONDS`, `POUNDCAKE_WATCHDOG_HEARTBEAT_CHECK_INTERVAL_SECONDS` | `true`, `300`, `30` |
| Bakery monitor heartbeat | `POUNDCAKE_BAKERY_MONITOR_HEARTBEAT_ENABLED`, `POUNDCAKE_BAKERY_MONITOR_HEARTBEAT_INTERVAL_SECONDS` | `true`, `30` |
| Incident reconciliation | `POUNDCAKE_INCIDENT_RECONCILE_ENABLED`, `POUNDCAKE_INCIDENT_RECONCILE_LIMIT` | `true`, `25` |
| Release update check | `POUNDCAKE_RELEASE_UPDATE_ENABLED`, `POUNDCAKE_RELEASE_UPDATE_OCI_REPOSITORY`, `POUNDCAKE_RELEASE_UPDATE_INCLUDE_PRERELEASES` | `true`, `oci://ghcr.io/rackerlabs/charts/poundcake`, `false` |
| Metrics | `POUNDCAKE_METRICS_ENABLED` | `true` |
| Prometheus reload | `POUNDCAKE_PROMETHEUS_RELOAD_ENABLED`, `POUNDCAKE_PROMETHEUS_RELOAD_URL` | `true`, `""` |
| Prometheus CRDs | `POUNDCAKE_PROMETHEUS_USE_CRDS` | `true` |
| Local kubeconfig | `POUNDCAKE_K8S_ALLOW_LOCAL_KUBECONFIG` | `false` |
| Secure cookie | `POUNDCAKE_FORCE_SECURE_COOKIE` | `true` |
| Fallback recipe | `POUNDCAKE_CATCH_ALL_RECIPE_NAME` | `fallback-recipe` |

Use the scheduled task controls to set the cadence of `incident-reconcile:bakery`
and `check-release-updates`. Their manifest defaults are 60 seconds and six
hours respectively.

Git plugin values can be set in Helm as `git.*`. When `git.repoUrl` or
`git.existingSecret` is set, the chart emits `POUNDCAKE_GIT_*` for the
git/github plugins. Plugin credentials configured in the UI still take
precedence for private-repo writes.

Git plugin deployment defaults. Per-credential operator config set through the
UI or credentials API overrides these:

| Env var | Default |
|---|---|
| `POUNDCAKE_GIT_REPO_URL` | `""` |
| `POUNDCAKE_GIT_BRANCH` | `main` |
| `POUNDCAKE_GIT_RULES_PATH` | `prometheus/rules` |
| `POUNDCAKE_GIT_WORKFLOWS_PATH` | `poundcake/workflows` |
| `POUNDCAKE_GIT_ACTIONS_PATH` | `poundcake/actions` |
| `POUNDCAKE_GIT_USER_NAME` | `PoundCake` |
| `POUNDCAKE_GIT_USER_EMAIL` | `poundcake@localhost` |
| `POUNDCAKE_GIT_PROVIDER` | `github` |

## Bakery Credential

The normal new-monitor path is a bootstrap Secret with `bootstrap-key-id` and
`bootstrap-key`. PoundCake calls Bakery's register API and persists the issued
`hmac_key_id` / `hmac_secret` as `bakery_monitor_hmac/default`. The Plugins UI
and `/api/v1/plugins/bakery/credentials` remain a recovery path for an already
issued monitor HMAC.

## Install Or Upgrade

Using the repo installer:

```bash
./install/install-poundcake-helm.sh --validate
./install/install-poundcake-helm.sh
```

Using Helm directly:

```bash
helm upgrade --install poundcake <poundcake-chart> \
  --namespace poundcake \
  --create-namespace \
  -f /etc/poundcake/helm-configs/poundcake/10-main-overrides.yaml
```

For private registries, configure pull secrets with `poundcakeImage.pullSecrets` and ensure the namespace has the referenced Docker registry secret.

## Connect a supported StackStorm runtime

Install StackStorm from [rackerlabs/poundcake-stackstorm](https://github.com/rackerlabs/poundcake-stackstorm),
then point this chart at it. Details and the verified lab commands are in
[plugins/stackstorm.md](plugins/stackstorm.md#install-stackstorm-and-connect-poundcake).

Minimum PoundCake values after ST2 is up:

```yaml
stackstorm:
  url: http://stackstorm-api.stackstorm.svc.cluster.local:9101
  verifySsl: false
```

Then import `stackstorm-apikeys/st2_api_key` with
`helm/devstack/configure-stackstorm-adapter.sh` (set `POUNDCAKE_NAMESPACE` and
`STACKSTORM_NAMESPACE`) or `cakectl plugins credentials set stackstorm`.

## Optional StackStorm Packs

The chart can install StackStorm `kubernetes` and `openstack` packs during startup. These are opt-in and should be configured through secured operator override files.

```yaml
stackstorm:
  bootstrap:
    packs:
      kubernetes:
        enabled: true
        version: ""
        config:
          kubeconfig: |
            apiVersion: v1
            kind: Config
            clusters: []
            contexts: []
            current-context: ""
            users: []
          caCert: ""
      openstack:
        enabled: true
        version: ""
        config:
          cloudsYaml: |
            clouds:
              target:
                auth:
                  auth_url: https://keystone.example.com:5000/v3
                  username: example
                  password: example
                  project_name: example
                  user_domain_name: Default
                  project_domain_name: Default
                region_name: RegionOne
          caCert: ""
```

For horizontally scaled StackStorm, use shared RWX storage for third-party pack files and virtualenvs:

```yaml
persistence:
  stackstormSharedStorage:
    enabled: true
    storageClassName: longhorn-rwx
    accessMode: ReadWriteMany
    packVolumeSize: 5Gi
    virtualenvVolumeSize: 10Gi
```

If the shared directories are owned by a non-default group, set `stackstormPodSecurityContext.fsGroup` and `supplementalGroups` to the owning numeric GID.

## Local Development Devstack

For local development, the `helm/devstack/` scripts manage a kind cluster with
PoundCake, Prometheus/Alertmanager, and StackStorm. See
[`helm/devstack/README.md`](../helm/devstack/README.md) for full reference.

### Full Devstack (Build, Deploy, Test)

```bash
# Tear down any existing devstack
DELETE_CLUSTER=true helm/devstack/destroy.sh

# Build images, create cluster, and deploy everything
helm/devstack/create.sh --build-images --all
```

### Individual Steps

The devstack script accepts flags for each step so you can run them independently:

```bash
# Build Docker images only
helm/devstack/create.sh --build-images

# Load pre-built images into an existing kind cluster
helm/devstack/create.sh --load-images

# Create kind cluster only (no Helm installs)
helm/devstack/create.sh --create-cluster --no-port-forward

# Install components individually on an existing cluster
helm/devstack/create.sh --poundcake
helm/devstack/create.sh --monitoring
helm/devstack/create.sh --stackstorm
```

### Devstack Flags

```bash
# Cluster and image options
helm/devstack/create.sh --build-images --load-images --create-cluster
helm/devstack/create.sh --skip-create-cluster
helm/devstack/create.sh --app-image myregistry/poundcake:v1 --ui-image myregistry/poundcake-ui:v1

# Component install options
helm/devstack/create.sh --all
helm/devstack/create.sh --poundcake --monitoring --stackstorm
helm/devstack/create.sh --all --skip-stackstorm-config

# Lifecycle options
helm/devstack/create.sh --all --no-port-forward
helm/devstack/create.sh --all --skip-node-sysctls
helm/devstack/create.sh --all --no-wait
helm/devstack/create.sh --all --timeout 20m
helm/devstack/create.sh --all --values /path/to/custom-values.yaml
```

After a devstack deploy, the UI is available at `http://127.0.0.1:8080`,
Prometheus at `http://127.0.0.1:9090`, and Alertmanager at
`http://127.0.0.1:9093` (when port-forwards are active).

### Teardown

```bash
# Uninstall Helm releases only; keep kind cluster
helm/devstack/destroy.sh

# Uninstall everything including the kind cluster
DELETE_CLUSTER=true helm/devstack/destroy.sh
```

## Verify

Wait for rollout:

```bash
kubectl -n poundcake rollout status deploy/poundcake-api --timeout=300s
kubectl -n poundcake rollout status deploy/poundcake-ui --timeout=300s
```

Check Bakery connection settings with an authenticated operator session.

```bash
helm get values poundcake -n poundcake -o yaml
cakectl --url https://poundcake.example.com plugins config show bakery
```

Check PoundCake health, plugins, and scheduled tasks with a reader session.

```bash
cakectl --url https://poundcake.example.com health-status
cakectl --url https://poundcake.example.com plugins list
cakectl --url https://poundcake.example.com plugins health bakery
cakectl --url https://poundcake.example.com scheduled-tasks status
```

Expected Bakery signals:

- `bakery` appears in `/api/v1/plugins`
- `/api/v1/plugins/bakery/configuration` shows a saved HTTPS `url`
- `/api/v1/plugins/bakery/configuration` reports `credential_configured=true`
- the `bakery` plugin reports `healthy` or `degraded` after its scheduled health order runs

## Operator Checks

Before applying production chart changes:

```bash
helm lint ./helm
helm unittest ./helm --file 'tests/unittest/*_test.yaml'
```

After deployment, use order timelines and scheduled task state to verify plugin work. Plugin health checks, Bakery communication, and scheduled plugin operations should all appear as normal orders with dishes and runtime rows.
