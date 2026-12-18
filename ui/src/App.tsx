import {
  createContext,
  type FocusEvent,
  type FormEvent,
  type ReactNode,
  useContext,
  useDeferredValue,
  useEffect,
  useId,
  useRef,
  useState,
  startTransition,
} from "react";
import {
  Link,
  NavLink,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useFieldArray, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";

import {
  apiFetch,
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  apiPut,
  ApiError,
} from "./api";
import {
  getDirectRecipeRun,
  importRecipeAutomationCredential,
  submitDirectRecipeRun,
  type RecipeAutomationCredential,
} from "./directRecipeApi";
import {
  compactJson,
  datetimeLocalToUtcIso,
  formatDate,
  formatLongDate,
  formatSuppressionEndsAt,
  localDatetimeInputValue,
  statusTone,
  titleize,
} from "./format";
import type {
  AppSettings,
  AuthMeRecord,
  AuthPrincipalRecord,
  AuthProviderRecord,
  AuthRoleBindingRecord,
  CommunicationPolicyRecord,
  CommunicationRouteRecord,
  DeleteResponse,
  DirectRecipeRunReceipt,
  DirectRecipeRunStatus,
  DishIngredientStatusRecord,
  DishStatusRecord,
  HealthResponse,
  CommunicationActivityRecord,
  CommunicationActivityStatusRecord,
  IncidentTimelineEvent,
  IncidentTimelineOrderRecord,
  IncidentTimelineResponse,
  IngredientRecord,
  ObservabilityOverviewResponse,
  OrderStatusRecord,
  PrometheusRuleRecord,
  PrometheusRuleResourceRecord,
  RepoSyncResponse,
  RecipeRecord,
  ScheduledTaskStatusRecord,
  ServicePluginConfigurationRecord,
  ServicePluginSummaryRecord,
  SuppressionStatusRecord,
} from "./contracts";
import {
  appSettingsSchema,
  authMeRecordSchema,
  authProviderRecordArraySchema,
  authPrincipalRecordArraySchema,
  authRoleBindingCreateRequestSchema,
  authRoleBindingRecordArraySchema,
  authRoleBindingRecordSchema,
  authRoleBindingUpdateRequestSchema,
  communicationActivityRecordArraySchema,
  communicationActivityStatusRecordArraySchema,
  communicationPolicyRecordSchema,
  communicationPolicyUpdateRequestSchema,
  deleteResponseSchema,
  dishIngredientStatusRecordArraySchema,
  dishStatusRecordArraySchema,
  healthResponseSchema,
  incidentTimelineResponseSchema,
  ingredientRecordArraySchema,
  ingredientStatusRecordArraySchema,
  ingredientRecordSchema,
  observabilityActivityStatusRecordArraySchema,
  operatorAuditRecordArraySchema,
  observabilityOverviewResponseSchema,
  operatorActionAcceptedResponseSchema,
  orderStatusRecordArraySchema,
  orderStatusRecordSchema,
  prometheusRuleListResponseSchema,
  prometheusRuleRecordSchema,
  recipeCreateRequestSchema,
  recipeRecordArraySchema,
  recipeRecordSchema,
  recipeStatusRecordArraySchema,
  recipeUpdateRequestSchema,
  repoSyncResponseSchema,
  servicePluginConfigurationRecordSchema,
  servicePluginSummaryRecordArraySchema,
  scheduledTaskStatusRecordSchema,
  scheduledTaskStatusRecordArraySchema,
  suppressionCreateRequestSchema,
  suppressionStatusRecordArraySchema,
  type UIOperatorActionRequest,
  uiOperatorActionRequestSchema,
  uiOperatorActionResponseSchema,
} from "./contracts";

const SettingsContext = createContext<AppSettings | null>(null);
const PrincipalContext = createContext<AuthMeRecord | null>(null);
const ServicePluginsContext = createContext<ServicePluginSummaryRecord[]>([]);
const ToastContext = createContext<(tone: "success" | "error", message: string) => void>(
  () => undefined,
);

interface ToastMessage {
  id: number;
  tone: "success" | "error";
  message: string;
}

type AlertRuleEditorRecord = PrometheusRuleRecord & { key: string };

const INCIDENT_STATUS_FILTERS = [
  { value: "new", label: "New" },
  { value: "processing", label: "Processing" },
  { value: "resolving", label: "Resolving" },
  { value: "waiting_clear", label: "Waiting clear" },
  { value: "waiting_ticket_close", label: "Waiting ticket close" },
  { value: "escalation", label: "Escalation" },
  { value: "complete", label: "Complete" },
  { value: "failed", label: "Failed" },
  { value: "errored", label: "Errored" },
  { value: "timeout", label: "Timeout" },
  { value: "canceled", label: "Canceled" },
];

const INCIDENT_VISIBLE_LABEL_KEYS = [
  "alertname",
  "namespace",
  "horizontalpodautoscaler",
  "deployment",
  "statefulset",
  "daemonset",
  "workload",
  "pod",
  "container",
  "service",
  "job",
  "endpoint",
  "affected_node",
  "node_hostname",
  "instance",
  "cluster",
];

const TICKETING_CHANNELS = new Set(["rackspace_core", "jira", "servicenow", "github", "pagerduty"]);

const workflowStepSchema = z.object({
  ingredient_id: z.coerce.number<number>().min(1, "Choose an ingredient template"),
  step_order: z.coerce.number<number>().min(1),
  on_success: z.string().min(1),
  run_phase: z.string().min(1),
  run_condition: z.string().min(1),
  parallel_group: z.coerce.number<number>().min(0),
  depth: z.coerce.number<number>().min(0),
  operation: z.string().optional(),
  service_payload_values: z.record(z.string(), z.any()).optional(),
  execution_parameters_override_text: z.string().optional(),
  service_payload_json: z.string().optional(),
  service_exec_expected_secs: z.number().int().positive().nullable().optional(),
  service_exec_timeout: z.number().int().positive().nullable().optional(),
  service_exec_expected_outcome: z.unknown().optional(),
});

const communicationRouteSchema = z.object({
  id: z.string().optional(),
  label: z.string().min(1, "Route label is required"),
  execution_target: z.string().min(1, "Provider is required"),
  destination_target: z.string().optional(),
  provider_config: z.record(z.string(), z.any()).default({}),
  enabled: z.boolean(),
  position: z.coerce.number<number>().min(1),
});

const workflowSchema = z.object({
  name: z.string().min(1, "Recipe name is required").max(255),
  description: z.string().optional(),
  enabled: z.boolean(),
  clear_timeout_sec: z.string().optional(),
  direct_execution_enabled: z.boolean(),
  direct_execution_schema_json: z.string(),
  edit_step_payload_as_json: z.boolean(),
  recipe_ingredients: z.array(workflowStepSchema).min(1, "Add at least one recipe step"),
  communications_mode: z.enum(["inherit", "local"]),
  communications_routes: z.array(communicationRouteSchema),
});

const EMPTY_DIRECT_INPUT_SCHEMA = { type: "object", additionalProperties: false, properties: {} };

type WorkflowFormInput = z.input<typeof workflowSchema>;
type WorkflowFormValues = z.output<typeof workflowSchema>;
type WorkflowForm = ReturnType<typeof useForm<WorkflowFormInput, unknown, WorkflowFormValues>>;

const PERMANENT_SUPPRESSION_ENDS_AT = "2099-12-31T23:59:59.000Z";

function emptySuppressionMatcher(prefill?: { matcher_key?: string; matcher_value?: string }) {
  return {
    label_key: prefill?.matcher_key || "alertname",
    operator: "eq",
    value: prefill?.matcher_value || "",
  };
}

const suppressionSchema = z.object({
  name: z.string().min(1, "Suppression name is required"),
  reason: z.string().optional(),
  starts_at: z.string().min(1, "Start time is required"),
  ends_mode: z.enum(["at_time", "until_canceled"]),
  ends_at: z.string().optional(),
  scope: z.enum(["matchers", "all"]),
  summary_ticket_enabled: z.boolean(),
  matchers: z.array(
    z.object({
      label_key: z.string().min(1, "Matcher key is required"),
      operator: z.string().min(1),
      value: z.string().optional(),
    }),
  ),
}).superRefine((values, ctx) => {
  if (values.ends_mode === "at_time" && !values.ends_at) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "End time is required.", path: ["ends_at"] });
  }
  if (values.scope === "matchers" && values.matchers.length < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Add at least one matcher.", path: ["matchers"] });
  }
});

function suppressionFormDefaults(prefill?: {
  name?: string;
  reason?: string;
  matcher_key?: string;
  matcher_value?: string;
}) {
  return {
    name: prefill?.name || "",
    reason: prefill?.reason || "",
    starts_at: localDatetimeInputValue(),
    ends_mode: "at_time" as const,
    ends_at: "",
    scope: "matchers" as const,
    summary_ticket_enabled: true,
    matchers: [emptySuppressionMatcher(prefill)],
  };
}

const communicationsPolicySchema = z.object({
  routes: z.array(communicationRouteSchema),
});

function App() {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  function notify(tone: "success" | "error", message: string) {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current, { id, tone, message }]);
  }

  useEffect(() => {
    if (!toasts.length) {
      return;
    }
    const timers = toasts.map((toast) =>
      window.setTimeout(() => {
        setToasts((current) => current.filter((item) => item.id !== toast.id));
      }, 3800),
    );
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [toasts]);

  return (
    <ToastContext.Provider value={notify}>
      <SessionGate />
      <div className="toast-stack" aria-live="polite" aria-atomic="true">
        {toasts.map((toast) => (
          <div className={`toast-card ${toast.tone}`} key={toast.id}>
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

function SessionGate() {
  const location = useLocation();

  if (isLoginPath(location.pathname)) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  const bootstrapQuery = useQuery({
    queryKey: ["settings", "auth-me", "service-plugins"],
    queryFn: async () => {
      const [settings, principal, servicePlugins] = await Promise.all([
        apiGet("/api/v1/settings", appSettingsSchema),
        apiGet("/api/v1/auth/me", authMeRecordSchema),
        apiGet("/api/v1/plugins", servicePluginSummaryRecordArraySchema),
      ]);
      return { settings, principal, servicePlugins };
    },
  });

  if (bootstrapQuery.isLoading) {
    return <FullscreenState title="Loading monitoring console" message="Checking session and loading workspace state." />;
  }

  if (bootstrapQuery.isError || !bootstrapQuery.data) {
    if (bootstrapQuery.error instanceof ApiError && bootstrapQuery.error.status === 401) {
      const nextTarget = `${location.pathname}${location.search}${location.hash}`;
      return <Navigate to={`/login?next=${encodeURIComponent(nextTarget)}`} replace />;
    }
    return (
      <FullscreenState
        title="Unable to load PoundCake"
        message={getErrorMessage(bootstrapQuery.error)}
        tone="error"
      />
    );
  }

  return (
    <SettingsContext.Provider value={bootstrapQuery.data.settings}>
      <PrincipalContext.Provider value={bootstrapQuery.data.principal}>
        <ServicePluginsContext.Provider value={bootstrapQuery.data.servicePlugins}>
          <Routes>
            <Route element={<ShellLayout />}>
              <Route path="/" element={<Navigate to="/overview" replace />} />
              <Route path="/overview" element={<OverviewPage />} />
              <Route path="/incidents" element={<OrdersPage />} />
              <Route path="/incidents/:orderId" element={<OrdersPage />} />
              <Route path="/orders" element={<RedirectPreserveQuery to="/incidents" />} />
              <Route path="/orders/:orderId" element={<RedirectIncidentFromOrder />} />
              <Route path="/communications" element={<CommunicationRoutesPage />} />
              <Route path="/communication-routes" element={<RedirectPreserveQuery to="/communications" />} />
              <Route path="/suppressions" element={<SuppressionsPage />} />
              <Route path="/operator-audit" element={<OperatorAuditPage />} />
              <Route path="/execution-activity" element={<ExecutionActivityPage />} />
              <Route path="/system-activity" element={<SystemActivityPage />} />
              <Route path="/config/alert-rules" element={<AlertRulesPage />} />
              <Route path="/config/alerts" element={<RedirectPreserveQuery to="/config/alert-rules" />} />
              <Route path="/config/plugins" element={<PluginsPage />} />
              <Route path="/config/plugins/:serviceType" element={<PluginsPage />} />
              <Route path="/config/communications" element={<CommunicationPolicyPage />} />
              <Route path="/config/communication-policy" element={<RedirectPreserveQuery to="/config/communications" />} />
              <Route path="/config/workflows" element={<WorkflowsPage />} />
              <Route path="/config/workflows/direct-runs" element={<DirectRecipeRunsPage />} />
              <Route path="/config/recipes" element={<RedirectPreserveQuery to="/config/workflows" />} />
              <Route path="/config/actions" element={<IngredientTemplatesPage />} />
              <Route path="/config/ingredient-templates" element={<RedirectPreserveQuery to="/config/actions" />} />
              <Route path="/config/access" element={<AccessPage />} />
              <Route path="*" element={<Navigate to="/overview" replace />} />
            </Route>
          </Routes>
        </ServicePluginsContext.Provider>
      </PrincipalContext.Provider>
    </SettingsContext.Provider>
  );
}

function LoginPage() {
  const [searchParams] = useSearchParams();
  const nextTarget = getLoginNextTarget(searchParams);
  const providersQuery = useQuery({
    queryKey: ["auth-providers"],
    queryFn: () =>
      apiFetch("/api/v1/auth/providers", authProviderRecordArraySchema, {}, { allowUnauthorized: true }),
  });
  const passwordProviders = (providersQuery.data || []).filter((provider) => provider.password_login);
  const browserProviders = (providersQuery.data || []).filter((provider) => provider.browser_login);
  const [provider, setProvider] = useState<string>("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [sessionMessage, setSessionMessage] = useState(
    "Sign in with a configured PoundCake auth provider to open the monitoring console.",
  );

  useEffect(() => {
    if (passwordProviders.length === 1) {
      setProvider(passwordProviders[0].name);
    }
  }, [passwordProviders]);

  useEffect(() => {
    let active = true;

    fetch("/api/v1/auth/me", {
      credentials: "same-origin",
    })
      .then((response) => {
        if (!active) {
          return;
        }

        if (response.ok) {
          setSessionMessage("Active session detected. Returning you to the monitoring console.");
          window.location.replace(nextTarget);
          return;
        }

        if (response.status !== 401) {
          setSessionMessage(`Session check returned ${response.status}. You can still sign in below.`);
        }
      })
      .catch(() => {
        if (active) {
          setSessionMessage("Session check is unavailable right now. You can still sign in below.");
        }
      });

    return () => {
      active = false;
    };
  }, [nextTarget]);

  const loginMutation = useMutation({
    mutationFn: async (credentials: { provider: string; username: string; password: string }) => {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(credentials),
      });

      const contentType = response.headers.get("content-type") || "";
      const body = contentType.includes("application/json")
        ? await response.json().catch(() => null)
        : await response.text().catch(() => "");

      if (!response.ok) {
        const detail =
          typeof body === "object" && body && "detail" in body
            ? String((body as { detail: unknown }).detail)
            : response.statusText;
        throw new Error(detail || "Sign in failed.");
      }

      return body;
    },
    onSuccess: () => {
      setSessionMessage("Sign-in successful. Opening your monitoring workspace.");
      window.location.replace(nextTarget);
    },
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitAttempted(true);
    loginMutation.reset();

    if (!username.trim() || !password || !provider) {
      return;
    }

    loginMutation.mutate({
      provider,
      username: username.trim(),
      password,
    });
  }

  const credentialError =
    !provider
      ? "Choose an auth provider to continue."
      : !username.trim() || !password
        ? "Username and password are required."
        : undefined;

  function handleBrowserLogin(providerName: string) {
    window.location.assign(
      `/api/v1/auth/oidc/login?provider=${encodeURIComponent(providerName)}&next=${encodeURIComponent(nextTarget)}`,
    );
  }

  return (
    <div className="login-screen">
      <div className="login-layout">
        <section className="login-hero-panel">
          <div className="eyebrow">PoundCake</div>
          <h1>See incidents, communications, ticket state, and plugin health in one place.</h1>
          <p>
            PoundCake&apos;s monitoring console is built for fast triage. Sign in to drill into live incidents,
            verify whether tickets were created, and confirm Teams or Discord updates were delivered.
          </p>

          <div className="login-highlight-grid">
            <div className="hint-card">
              <strong>Order drilldowns</strong>
              <p>Open a single order and follow its timeline, communication routes, and latest dish outcome.</p>
            </div>
            <div className="hint-card">
              <strong>Communication visibility</strong>
              <p>Track delivery status for ticketing and chat routes.</p>
            </div>
            <div className="hint-card">
              <strong>Clear configuration tools</strong>
              <p>Edit alert rules, recipes, and ingredient templates with inline help that explains each field in plain language.</p>
            </div>
          </div>
        </section>

        <section className="login-panel">
          <div className="eyebrow">Secure access</div>
          <h2>Sign in to the monitoring console</h2>
          <p>{sessionMessage}</p>
          <div className="login-meta">
            <span className="version-chip">Next stop: {getRouteName(nextTarget)}</span>
          </div>

          {providersQuery.isError ? (
            <PageError compact message={getErrorMessage(providersQuery.error)} />
          ) : null}

          {passwordProviders.length ? (
            <form className="form-stack" onSubmit={handleSubmit}>
              {passwordProviders.length > 1 ? (
                <FormField label="Provider">
                  <select
                    onChange={(event) => {
                      if (loginMutation.isError) {
                        loginMutation.reset();
                      }
                      setSubmitAttempted(false);
                      setProvider(event.target.value);
                    }}
                    value={provider}
                  >
                    <option value="">Choose a provider</option>
                    {passwordProviders.map((option) => (
                      <option key={option.name} value={option.name}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </FormField>
              ) : null}

              <FormField label="Username">
                <input
                  autoComplete="username"
                  autoFocus
                  onChange={(event) => {
                    if (loginMutation.isError) {
                      loginMutation.reset();
                    }
                    setSubmitAttempted(false);
                    setUsername(event.target.value);
                  }}
                  placeholder="Enter your username"
                  type="text"
                  value={username}
                />
              </FormField>

              <FormField label="Password">
                <input
                  autoComplete="current-password"
                  onChange={(event) => {
                    if (loginMutation.isError) {
                      loginMutation.reset();
                    }
                    setSubmitAttempted(false);
                    setPassword(event.target.value);
                  }}
                  placeholder="Enter your password"
                  type="password"
                  value={password}
                />
              </FormField>

              {loginMutation.isError ? <PageError compact message={getErrorMessage(loginMutation.error)} /> : null}
              {!loginMutation.isError && submitAttempted && credentialError ? (
                <div className="login-note">{credentialError}</div>
              ) : null}

              <div className="form-actions">
                <button className="primary-button" disabled={loginMutation.isPending} type="submit">
                  {loginMutation.isPending ? "Signing in..." : "Sign in"}
                </button>
              </div>
            </form>
          ) : null}

          {browserProviders.length ? (
            <div className="form-stack">
              {passwordProviders.length ? <div className="login-note">Or continue with single sign-on.</div> : null}
              <div className="form-actions">
                {browserProviders.map((browserProvider) => (
                  <button
                    className="ghost-button"
                    key={browserProvider.name}
                    type="button"
                    onClick={() => handleBrowserLogin(browserProvider.name)}
                  >
                    Sign in with {browserProvider.label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {!providersQuery.isError && !passwordProviders.length && !browserProviders.length ? (
            <div className="login-note">No browser-capable login providers are configured right now.</div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function ShellLayout() {
  const settings = useSettings();
  const principal = usePrincipal();
  const servicePlugins = useServicePlugins();
  const location = useLocation();

  async function handleLogout() {
    await fetch("/api/v1/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    window.location.assign("/login");
  }

  const routeName = getRouteName(location.pathname);
  const externalPlugins = servicePlugins.filter((plugin) => plugin.plugin_type === "external_plugin");
  const enabledPlugins = externalPlugins.filter((plugin) => plugin.enabled);
  const pluginHealthSummary = summarizePluginHealth(enabledPlugins);
  const pluginHealthStatus = pluginHealthSummary.notReady ? "degraded" : "active";
  const pluginHealthDetail = pluginHealthSummary.initializing
    ? `, ${pluginHealthSummary.initializing} initializing`
    : "";
  const pluginHealthLabel = enabledPlugins.length
    ? `Plugins: ${pluginHealthSummary.ready}/${enabledPlugins.length} ready${pluginHealthDetail}`
    : "Plugins: none";

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand-card">
          <div className="eyebrow">PoundCake</div>
          <h1>Monitoring Console</h1>
          <p>One place to triage orders, track communication routes, and manage recipe logic.</p>
          <div className="version-chip">v{settings.version}</div>
          <div className="login-note">
            {principal.display_name || principal.username} • role: {rbacRoleLabel(principal)}
          </div>
        </div>

        <nav className="nav-stack" aria-label="Primary navigation">
          <NavGroup
            title="Operations"
            items={[
              { to: "/overview", label: "Overview" },
              { to: "/incidents", label: "Incidents" },
              { to: "/communications", label: "Communications" },
              { to: "/suppressions", label: "Suppressions" },
              { to: "/operator-audit", label: "Operator Audit" },
              { to: "/execution-activity", label: "Work Execution Activity" },
              { to: "/system-activity", label: "System Activity" },
            ]}
          />
          <NavGroup
            title="Configuration"
            items={[
              { to: "/config/alert-rules", label: "Alert Rules" },
              { to: "/config/plugins", label: "Plugins" },
              { to: "/config/communications", label: "Global Communications" },
              { to: "/config/workflows", label: "Workflows" },
              { to: "/config/actions", label: "Actions" },
              ...(canManageAccess(principal) ? [{ to: "/config/access", label: "RBAC" }] : []),
            ]}
          />
        </nav>

        <div className="sidebar-footer">
          <button className="ghost-button" type="button" onClick={handleLogout}>
            Log out
          </button>
        </div>
      </aside>

      <div className="content-shell">
        <header className="topbar">
          <div>
            <div className="eyebrow">PoundCake</div>
            <h2>{routeName}</h2>
          </div>
          <div className="topbar-meta">
            <StatusBadge status={pluginHealthStatus}>
              {pluginHealthLabel}
            </StatusBadge>
          </div>
        </header>

        <main className="page-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function OverviewPage() {
  const principal = usePrincipal();
  const settings = useSettings();
  const servicePlugins = useServicePlugins();
  const k8sPlugin = servicePlugins.find((plugin) => plugin.service_type === "k8s");
  const dataQuery = useQuery({
    queryKey: ["overview-dashboard"],
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const [health, overview, activity, incidents, dishes, communications, suppressions] =
        await Promise.all([
          apiGet("/api/v1/health/status", healthResponseSchema),
          apiGet("/api/v1/observability/overview", observabilityOverviewResponseSchema),
          apiGet("/api/v1/observability/activity/status?limit=10&order_scope=operator", observabilityActivityStatusRecordArraySchema),
          apiGet("/api/v1/orders/status?limit=8&order_scope=operator", orderStatusRecordArraySchema),
          apiGet("/api/v1/dishes/status?limit=100&order_scope=operator", dishStatusRecordArraySchema),
          apiGet("/api/v1/communications/activity/status?limit=8", communicationActivityStatusRecordArraySchema),
          apiGet("/api/v1/suppressions/status?limit=8", suppressionStatusRecordArraySchema),
        ]);
      return { health, overview, activity, incidents, dishes, communications, suppressions };
    },
  });
  const alertRulesQuery = useQuery({
    queryKey: ["overview-alert-rules", settings.prometheus_crd_namespace],
    enabled: Boolean(k8sPlugin),
    refetchInterval: 60_000,
    queryFn: () =>
      apiGet(
        `/api/v1/plugins/k8s/prometheus-rules?namespace=${encodeURIComponent(settings.prometheus_crd_namespace || "monitoring")}`,
        prometheusRuleListResponseSchema,
      ),
  });

  if (dataQuery.isLoading) {
    return <PageLoading message="Loading overview signal, order flow, and recent work execution activity." />;
  }

  if (dataQuery.isError || !dataQuery.data) {
    return <PageError message={getErrorMessage(dataQuery.error)} />;
  }

  const { health, overview, activity, incidents, dishes, communications, suppressions } = dataQuery.data;
  const activeOrders = incidents.filter((item) => item.is_active).slice(0, 5);
  const failedCommunications = communications.filter(
    (item) => statusTone(item.remote_state || item.lifecycle_state) === "bad",
  );
  const externalPlugins = servicePlugins.filter((plugin) => plugin.plugin_type === "external_plugin");
  const enabledPlugins = externalPlugins.filter((plugin) => plugin.enabled);
  const pluginHealthSummary = summarizePluginHealth(enabledPlugins);

  return (
    <div className="page-stack">
      <section className="hero-panel">
        <div>
          <div className="eyebrow">Operations overview</div>
          <h3>What needs attention right now</h3>
          <p>
            Use this workspace to jump from system health to active incidents, outbound communications,
            and recent dish work execution activity. Your current RBAC role controls which actions are available.
          </p>
        </div>
        <div className="hero-strip">
          <MetricPill label="Your RBAC role" value={rbacRoleLabel(principal)} />
          <MetricPill label="Open incidents" value={String(activeOrders.length)} />
          <MetricPill label="Failed dishes" value={String(overview.failures.dishes_failed)} />
          <MetricPill label="Platform" value={health.status} />
        </div>
      </section>

      <div className="status-grid">
        <Link className="metric-card-link" to="/config/alert-rules">
          <MetricCard
            title="Alert Rules"
            value={
              !k8sPlugin
                ? "Not configured"
                : alertRulesQuery.isError
                  ? "Unavailable"
                  : String(alertRulesQuery.data?.alert_count ?? "…")
            }
            tone={!k8sPlugin || alertRulesQuery.isError ? "unknown" : "healthy"}
          >
            {k8sPlugin ? "Live PrometheusRule alerts" : "Kubernetes plugin is not registered"}
          </MetricCard>
        </Link>
        <Link className="metric-card-link" to="/communications">
          <MetricCard title="Communications" value={String(communications.length)} tone={failedCommunications.length ? "failed" : "healthy"}>
            Failed routes: {failedCommunications.length}
          </MetricCard>
        </Link>
        <Link className="metric-card-link" to="/execution-activity">
          <MetricCard title="Dish Executions" value={String(dishes.length)} tone={overview.failures.orders_failed ? "warning" : "healthy"}>
            Order failures: {overview.failures.orders_failed}
          </MetricCard>
        </Link>
        <Link className="metric-card-link" to="/config/plugins">
          <MetricCard title="Plugins" value={String(enabledPlugins.length)} tone={pluginHealthSummary.notReady ? "warning" : "healthy"}>
            Not ready plugins: {pluginHealthSummary.notReady}
          </MetricCard>
        </Link>
      </div>

      <div className="overview-grid">
        <Panel title="Active Incidents" subtitle="Click any incident to open its full drilldown.">
          <div className="list-stack">
            {activeOrders.length ? (
              activeOrders.map((incident) => (
                <Link className="feed-row" to={`/incidents/${incident.id}`} key={incident.id}>
                  <div>
                    <strong>{incident.alert_group_name}</strong>
                    <p>
                      {titleize(incident.order_type)} • {incident.instance || "No instance"} •{" "}
                      {incident.severity || "unknown severity"}
                    </p>
                  </div>
                  <StatusBadge status={incident.processing_status}>{incident.processing_status}</StatusBadge>
                </Link>
              ))
            ) : (
              <EmptyState message="No active incidents right now." />
            )}
          </div>
        </Panel>

        <Panel title="Recent Work Execution Activity" subtitle="The feed combines orders, communication routes, suppressions, and dish work executions.">
          <div className="list-stack">
            {activity.map((item) => (
              <Link className="feed-row" key={`${item.type}-${item.target_id}`} to={item.link_hint || "/overview"}>
                <div>
                  <div className="feed-title-row">
                    <strong>{item.title}</strong>
                    <span className="feed-type">{item.type}</span>
                  </div>
                  <p>{item.summary || "No summary available."}</p>
                </div>
                <div className="feed-meta">
                  <StatusBadge status={item.status}>{item.status}</StatusBadge>
                  <span>{formatDate(item.timestamp)}</span>
                </div>
              </Link>
            ))}
          </div>
        </Panel>

        <Panel title="Communications" subtitle="Track ticketable routes and chat notifications in one feed.">
          <div className="list-stack">
            {communications.slice(0, 6).map((item) => (
              <Link className="feed-row" key={item.communication_id} to={item.reference_type === "incident" ? `/incidents/${item.reference_id}` : "/communications"}>
                <div>
                  <strong>{item.reference_name || item.reference_id}</strong>
                  <p>
                    {titleize(item.channel)} • {item.destination || "No destination"} •{" "}
                    {titleize(item.remote_state || item.lifecycle_state || "pending")}
                  </p>
                </div>
                <div className="feed-meta">
                  <StatusBadge status={item.remote_state || item.lifecycle_state}>{item.remote_state || item.lifecycle_state || "unknown"}</StatusBadge>
                  <span>{formatDate(item.updated_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        </Panel>

        <Panel title="Suppressions" subtitle="Time-boxed monitoring suppressions and their impact.">
          <div className="list-stack">
            {suppressions.slice(0, 6).map((item) => (
              <Link className="feed-row" key={item.id} to={`/suppressions?suppression=${item.id}`}>
                <div>
                  <strong>{item.name}</strong>
                  <p>{item.reason || "No reason provided."}</p>
                </div>
                <div className="feed-meta">
                  <StatusBadge status={item.status}>{item.status}</StatusBadge>
                  <span>{formatDate(item.ends_at)}</span>
                </div>
              </Link>
            ))}
          </div>
        </Panel>
      </div>

      <Panel title="Runbook hints" subtitle="Operational hints from the observability overview endpoint.">
        <div className="hint-grid">
          {overview.failures.runbook_hints.length ? (
            overview.failures.runbook_hints.map((hint) => <div className="hint-card" key={hint}>{hint}</div>)
          ) : (
            <EmptyState message="No runbook hints at the moment." />
          )}
        </div>
      </Panel>
    </div>
  );
}

function PluginsPage() {
  const { serviceType } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const notify = useToast();
  const principal = usePrincipal();
  const servicePlugins = useServicePlugins();
  const selectedPlugin =
    servicePlugins.find((plugin) => plugin.service_type === serviceType) ||
    servicePlugins.find((plugin) => plugin.enabled) ||
    servicePlugins[0];
  const [enabledInput, setEnabledInput] = useState(false);
  const [intervalInput, setIntervalInput] = useState("");
  const [healthIntervalInput, setHealthIntervalInput] = useState("");
  const [queryLimitInput, setQueryLimitInput] = useState("");
  const [operatorConfigInput, setOperatorConfigInput] = useState<Record<string, string | boolean>>({});
  const [operatorCredentialKeyIdInput, setOperatorCredentialKeyIdInput] = useState("default");
  const [operatorCredentialInput, setOperatorCredentialInput] = useState("");
  const [operatorCredentialInputs, setOperatorCredentialInputs] = useState<Record<string, string>>({});
  const [operatorCredentialTouched, setOperatorCredentialTouched] = useState(false);
  const [operatorCredentialField, setOperatorCredentialField] = useState("token");
  const [pendingPluginControlReview, setPendingPluginControlReview] = useState<{
    summary: Array<{ label: string; value: string }>;
    changes: ReviewChangeRow[];
    payload: {
      plugin?: {
        enabled?: boolean;
        run_interval_seconds?: number;
        query_limit?: number;
        health_check_interval_seconds?: number;
      };
      scheduledTasks?: Array<{
        id: number;
        is_enabled?: boolean;
        run_interval_seconds?: number;
      }>;
    };
    requireText?: string;
    consequence?: string;
  } | null>(null);
  const [pendingAdapterReview, setPendingAdapterReview] = useState<{
    summary: Array<{ label: string; value: string }>;
    changes: ReviewChangeRow[];
    requireText?: string;
    consequence?: string;
  } | null>(null);
  const [scheduledTaskInputs, setScheduledTaskInputs] = useState<
    Record<number, { enabled: boolean; interval: string }>
  >({});
  const canManageAdapterConfiguration = hasRole(principal, "operator");
  const canManageAdapterCredentials = hasRole(principal, "admin");

  const scheduledTasksQuery = useQuery({
    queryKey: ["scheduled-tasks", selectedPlugin?.service_type],
    enabled: Boolean(selectedPlugin?.service_type),
    queryFn: () =>
      apiGet(
        `/api/v1/scheduled-tasks/status?service_type=${encodeURIComponent(selectedPlugin?.service_type || "")}`,
        scheduledTaskStatusRecordArraySchema,
      ),
  });

  const operatorConfigQuery = useQuery({
    queryKey: ["plugin-configuration", selectedPlugin?.service_type],
    enabled: selectedPlugin?.plugin_type === "external_plugin" && canManageAdapterConfiguration,
    queryFn: () =>
      apiGet(
        `/api/v1/plugins/${encodeURIComponent(selectedPlugin?.service_type || "")}/configuration`,
        servicePluginConfigurationRecordSchema,
      ),
  });

  useEffect(() => {
    if (!serviceType && selectedPlugin) {
      startTransition(() => {
        navigate(`/config/plugins/${encodeURIComponent(selectedPlugin.service_type)}`, { replace: true });
      });
    }
  }, [navigate, selectedPlugin, serviceType]);

  useEffect(() => {
    setEnabledInput(Boolean(selectedPlugin?.enabled));
    setIntervalInput(
      selectedPlugin?.run_interval_seconds ? String(selectedPlugin.run_interval_seconds) : "",
    );
  }, [selectedPlugin?.enabled, selectedPlugin?.run_interval_seconds, selectedPlugin?.service_type]);

  useEffect(() => {
    setQueryLimitInput(selectedPlugin?.query_limit ? String(selectedPlugin.query_limit) : "");
  }, [selectedPlugin?.query_limit, selectedPlugin?.service_type]);

  useEffect(() => {
    setHealthIntervalInput(
      selectedPlugin?.health_check_interval_seconds
        ? String(selectedPlugin.health_check_interval_seconds)
        : "",
    );
  }, [selectedPlugin?.health_check_interval_seconds, selectedPlugin?.service_type]);

  useEffect(() => {
    if (selectedPlugin?.plugin_type !== "external_plugin") {
      return;
    }
    setOperatorConfigInput(normalizeUiConfig(operatorConfigQuery.data?.config || {}));
    setOperatorCredentialKeyIdInput(operatorConfigQuery.data?.credential_key_id || "default");
    setOperatorCredentialField(defaultCredentialField(operatorConfigQuery.data?.credential_type));
    setOperatorCredentialInput("");
    setOperatorCredentialInputs({});
    setOperatorCredentialTouched(false);
  }, [
    selectedPlugin?.plugin_type,
    selectedPlugin?.service_type,
    operatorConfigQuery.data?.config,
    operatorConfigQuery.data?.credential_key_id,
    operatorConfigQuery.data?.credential_type,
  ]);

  useEffect(() => {
    const nextInputs: Record<number, { enabled: boolean; interval: string }> = {};
    for (const task of scheduledTasksQuery.data || []) {
      nextInputs[task.id] = {
        enabled: task.is_enabled,
        interval: String(task.run_interval_seconds),
      };
    }
    setScheduledTaskInputs(nextInputs);
  }, [scheduledTasksQuery.data, selectedPlugin?.service_type]);

  const updatePluginMutation = useMutation({
    mutationFn: async (values: {
      plugin?: {
        enabled?: boolean;
        run_interval_seconds?: number;
        query_limit?: number;
        health_check_interval_seconds?: number;
      };
      scheduledTasks?: Array<{
        id: number;
        is_enabled?: boolean;
        run_interval_seconds?: number;
      }>;
    }) => {
      if (!selectedPlugin) {
        throw new Error("No plugin selected");
      }
      logOperatorAction({
        surface: "configuration.plugins",
        action: "save_plugin_controls",
        status: "attempt",
        target: selectedPlugin.service_type,
        details: {
          plugin_fields: Object.keys(values.plugin || {}),
          scheduled_task_updates: (values.scheduledTasks || []).map((task) => task.id),
        },
      });
      if (values.plugin && Object.keys(values.plugin).length) {
        await apiPatch(
          `/api/v1/plugins/${encodeURIComponent(selectedPlugin.service_type)}`,
          z.unknown(),
          values.plugin,
        );
      }
      await Promise.all(
        (values.scheduledTasks || []).map((task) =>
          apiPatch(`/api/v1/scheduled-tasks/${task.id}`, z.unknown(), {
            ...(task.is_enabled === undefined ? {} : { is_enabled: task.is_enabled }),
            ...(task.run_interval_seconds === undefined
              ? {}
              : { run_interval_seconds: task.run_interval_seconds }),
          }),
        ),
      );
    },
    onSuccess: async (_response, values) => {
      logOperatorAction({
        surface: "configuration.plugins",
        action: "save_plugin_controls",
        status: "success",
        target: selectedPlugin?.service_type,
        details: {
          plugin_fields: Object.keys(values.plugin || {}),
          scheduled_task_updates: (values.scheduledTasks || []).map((task) => task.id),
        },
      });
      setPendingPluginControlReview(null);
      notify("success", "Plugin controls updated. Verify plugin health and scheduled task status after this change.");
      await queryClient.invalidateQueries({ queryKey: ["settings", "auth-me", "service-plugins"] });
      await queryClient.invalidateQueries({ queryKey: ["scheduled-tasks"] });
    },
    onError: (error, values) => {
      logOperatorAction({
        surface: "configuration.plugins",
        action: "save_plugin_controls",
        status: "failure",
        target: selectedPlugin?.service_type,
        details: {
          plugin_fields: Object.keys(values.plugin || {}),
          scheduled_task_updates: (values.scheduledTasks || []).map((task) => task.id),
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const saveOperatorPluginConfigMutation = useMutation({
    mutationFn: async (): Promise<ServicePluginConfigurationRecord> => {
      if (!selectedPlugin) {
        throw new Error("No plugin selected");
      }
      const serviceType = selectedPlugin.service_type;
      const credentialPayload = buildCredentialPayload(
        editableOperatorCredentialRequirements,
        operatorConfigQuery.data?.credential_type,
        operatorCredentialField,
        operatorCredentialInput,
        operatorCredentialInputs,
      );
      const response = await apiPut(
        `/api/v1/plugins/${encodeURIComponent(serviceType)}/configuration`,
        servicePluginConfigurationRecordSchema,
        {
          config: serializeUiConfig(operatorConfigInput, operatorConfigQuery.data?.config_schema),
        },
      );
      if (credentialPayload) {
        return apiPut(
          `/api/v1/plugins/${encodeURIComponent(serviceType)}/credentials`,
          servicePluginConfigurationRecordSchema,
          {
            credential_type: operatorConfigQuery.data?.credential_type,
            credential_key_id: operatorCredentialKeyIdInput.trim() || "default",
            credential_payload: credentialPayload,
            rotate_credential: true,
          },
        );
      }
      return response;
    },
    onSuccess: async (response) => {
      logOperatorAction({
        surface: "configuration.plugins",
        action: "save_adapter_connection",
        status: "success",
        target: response.service_type,
        details: {
          credential_configured: response.credential_configured,
          credential_key_id: response.credential_key_id,
          config_field_count: Object.keys(response.config || {}).length,
        },
      });
      queryClient.setQueryData(
        ["plugin-configuration", response.service_type],
        response,
      );
      setOperatorConfigInput(normalizeUiConfig(response.config || {}));
      setOperatorCredentialKeyIdInput(response.credential_key_id || "default");
      setOperatorCredentialField(defaultCredentialField(response.credential_type));
      setOperatorCredentialInput("");
      setOperatorCredentialInputs({});
      setOperatorCredentialTouched(false);
      setPendingAdapterReview(null);
      await queryClient.invalidateQueries({ queryKey: ["plugin-configuration"] });
      await queryClient.invalidateQueries({ queryKey: ["settings", "auth-me", "service-plugins"] });
      notify("success", "Plugin connection configuration saved. Verify plugin health and run a connection test if this adapter is already active.");
    },
    onError: (error) => {
      logOperatorAction({
        surface: "configuration.plugins",
        action: "save_adapter_connection",
        status: "failure",
        target: selectedPlugin?.service_type,
        details: {
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const runScheduledTaskNowMutation = useMutation({
    mutationFn: async (task: ScheduledTaskStatusRecord) =>
      apiPost(
        `/api/v1/scheduled-tasks/${task.id}/run-now`,
        scheduledTaskStatusRecordSchema,
      ),
    onSuccess: async (task) => {
      notify("success", `${scheduledTaskRunActionLabel(task)} requested.`);
      await queryClient.invalidateQueries({ queryKey: ["scheduled-tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["settings", "auth-me", "service-plugins"] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });

  const internalPlugins = servicePlugins.filter((plugin) => plugin.plugin_type === "internal_plugin");
  const externalPlugins = servicePlugins.filter((plugin) => plugin.plugin_type === "external_plugin");
  const enabledCount = servicePlugins.filter((plugin) => plugin.enabled).length;
  const internalCount = internalPlugins.length;
  const pluginHealthSummary = summarizePluginHealth(externalPlugins.filter((plugin) => plugin.enabled));
  const selectedScheduledTasks = scheduledTasksQuery.data || [];
  const selectedPluginIsExternal = selectedPlugin?.plugin_type === "external_plugin";
  const canUpdatePluginConfig = hasRole(principal, "operator");
  const canManageScheduledTasks = hasRole(principal, "operator");
  const selectedPluginSupportsQueryLimit =
    selectedPlugin?.service_type === "prep-chef" || selectedPlugin?.service_type === "timer";
  const selectedWorkerState = selectedPlugin?.enabled ? "enabled" : "paused";
  const currentIntervalInput = selectedPlugin?.run_interval_seconds
    ? String(selectedPlugin.run_interval_seconds)
    : "";
  const currentQueryLimitInput = selectedPlugin?.query_limit ? String(selectedPlugin.query_limit) : "";
  const currentHealthIntervalInput = selectedPlugin?.health_check_interval_seconds
    ? String(selectedPlugin.health_check_interval_seconds)
    : "";
  const parsedInterval = Number.parseInt(intervalInput, 10);
  const parsedQueryLimit = Number.parseInt(queryLimitInput, 10);
  const parsedHealthInterval = Number.parseInt(healthIntervalInput, 10);
  const intervalChanged = Boolean(selectedPlugin?.config_editable) && intervalInput.trim() !== currentIntervalInput;
  const queryLimitChanged =
    Boolean(selectedPluginSupportsQueryLimit) &&
    queryLimitInput.trim() !== currentQueryLimitInput;
  const healthIntervalChanged =
    Boolean(selectedPluginIsExternal) &&
    healthIntervalInput.trim() !== currentHealthIntervalInput;
  const operatorConfig = operatorConfigQuery.data?.config || {};
  const editableOperatorCredentialRequirements = editableCredentialRequirements(
    operatorConfigQuery.data?.credential_requirements,
  );
  const canEditAdapterCredentials = Boolean(
    canManageAdapterCredentials && editableOperatorCredentialRequirements.length,
  );
  const credentialDirty = Boolean(
    operatorCredentialTouched &&
      (credentialInputHasNewValue(operatorCredentialInput) ||
        Object.values(operatorCredentialInputs).some((value) => credentialInputHasNewValue(value))),
  );
  const operatorConfigDirty = Boolean(
    selectedPluginIsExternal &&
      comparableOperatorConfig(
        serializeUiConfig(operatorConfigInput, operatorConfigQuery.data?.config_schema),
        operatorConfigQuery.data?.config_schema,
      ) !==
        comparableOperatorConfig(operatorConfig, operatorConfigQuery.data?.config_schema),
  );
  const savedCredentialKeyId = operatorConfigQuery.data?.credential_key_id || "default";
  const requestedCredentialKeyId = operatorCredentialKeyIdInput.trim() || "default";
  const operatorCredentialDirty = Boolean(
    selectedPluginIsExternal &&
      canEditAdapterCredentials &&
      (requestedCredentialKeyId !== savedCredentialKeyId || credentialDirty),
  );
  const enabledChanged =
    Boolean(selectedPlugin?.config_editable || selectedPluginIsExternal) &&
    enabledInput !== Boolean(selectedPlugin?.enabled);
  const pluginConfigDirty = Boolean(
    enabledChanged || intervalChanged || queryLimitChanged || healthIntervalChanged,
  );
  const scheduledTaskConfigDirty = selectedScheduledTasks.some((task) => {
    const input = scheduledTaskInputs[task.id];
    return Boolean(
      input &&
        (input.enabled !== task.is_enabled || input.interval.trim() !== String(task.run_interval_seconds)),
    );
  });
  const canSavePluginPage = Boolean(
    (pluginConfigDirty && canUpdatePluginConfig) ||
      (scheduledTaskConfigDirty && canManageScheduledTasks),
  );
  const canSaveOperatorPluginConfig = Boolean(
    selectedPluginIsExternal &&
      canManageAdapterConfiguration &&
      (operatorConfigDirty || operatorCredentialDirty),
  );
  const operatorCredentialRequired = hasRequiredCredentialRequirement(
    editableOperatorCredentialRequirements,
  );
  const canUseSavedAdapterState = Boolean(
    !selectedPluginIsExternal ||
      (!operatorCredentialRequired || operatorConfigQuery.data?.credential_configured) &&
        !operatorConfigDirty &&
        !operatorCredentialDirty &&
        !saveOperatorPluginConfigMutation.isPending,
  );

  const savePluginConfig = () => {
    if (!selectedPlugin) {
      return;
    }
    const payload: {
      enabled?: boolean;
      run_interval_seconds?: number;
      query_limit?: number;
      health_check_interval_seconds?: number;
    } = {};

    if (selectedPlugin.config_editable || selectedPluginIsExternal) {
      if (enabledChanged) {
        payload.enabled = enabledInput;
      }
    }

    if (selectedPlugin.config_editable) {
      if (!Number.isFinite(parsedInterval) || parsedInterval < 1) {
        notify("error", "Run interval must be at least 1 second.");
        return;
      }
      if (intervalChanged) {
        payload.run_interval_seconds = parsedInterval;
      }
      if (selectedPluginSupportsQueryLimit) {
        if (!Number.isFinite(parsedQueryLimit) || parsedQueryLimit < 1) {
          notify("error", "Query limit must be at least 1.");
          return;
        }
        if (queryLimitChanged) {
          payload.query_limit = parsedQueryLimit;
        }
      }
    }

    if (selectedPluginIsExternal) {
      if (!Number.isFinite(parsedHealthInterval) || parsedHealthInterval < 1) {
        notify("error", "Health check interval must be at least 1 second.");
        return;
      }
      if (healthIntervalChanged) {
        payload.health_check_interval_seconds = parsedHealthInterval;
      }
    }

    const scheduledTaskUpdates: Array<{
      id: number;
      is_enabled?: boolean;
      run_interval_seconds?: number;
    }> = [];
    for (const task of selectedScheduledTasks) {
      const input = scheduledTaskInputs[task.id];
      if (!input) {
        continue;
      }
      const taskPayload: {
        id: number;
        is_enabled?: boolean;
        run_interval_seconds?: number;
      } = { id: task.id };
      if (input.enabled !== task.is_enabled) {
        taskPayload.is_enabled = input.enabled;
      }
      if (input.interval.trim() !== String(task.run_interval_seconds)) {
        const parsedTaskInterval = Number.parseInt(input.interval, 10);
        if (!Number.isFinite(parsedTaskInterval) || parsedTaskInterval < 1) {
          notify("error", `Scheduled task ${task.task_key} interval must be at least 1 second.`);
          return;
        }
        taskPayload.run_interval_seconds = parsedTaskInterval;
      }
      if (Object.keys(taskPayload).length > 1) {
        scheduledTaskUpdates.push(taskPayload);
      }
    }

    if (scheduledTaskUpdates.length && !canManageScheduledTasks) {
      notify("error", "Only operators can update scheduled task frequencies.");
      return;
    }

    if (!Object.keys(payload).length && !scheduledTaskUpdates.length) {
      notify("success", "No plugin changes to save.");
      return;
    }
    const mutationPayload = {
      plugin: Object.keys(payload).length ? payload : undefined,
      scheduledTasks: scheduledTaskUpdates,
    };
    const pluginWillBeDisabled = mutationPayload.plugin?.enabled === false;
    const pluginChanges = mutationPayload.plugin
      ? reviewChangeRows(
        {
          enabled: selectedPlugin.enabled,
          run_interval_seconds: selectedPlugin.run_interval_seconds,
          query_limit: selectedPlugin.query_limit,
          health_check_interval_seconds: selectedPlugin.health_check_interval_seconds,
        },
        mutationPayload.plugin,
        {
          enabled: "Plugin enabled",
          run_interval_seconds: "Run interval (sec)",
          query_limit: "Query limit",
          health_check_interval_seconds: "Health interval (sec)",
        },
      )
      : [];
    const scheduledTaskChanges = scheduledTaskUpdates.flatMap((taskPayload) => {
      const currentTask = scheduledTasksQuery.data?.find((item) => item.id === taskPayload.id);
      if (!currentTask) {
        return [];
      }
      const nextTask = {
        is_enabled: taskPayload.is_enabled ?? currentTask.is_enabled,
        run_interval_seconds: taskPayload.run_interval_seconds ?? currentTask.run_interval_seconds,
      };
      return reviewChangeRows(
        {
          is_enabled: currentTask.is_enabled,
          run_interval_seconds: currentTask.run_interval_seconds,
        },
        nextTask,
        {
          is_enabled: `${currentTask.task_key} enabled`,
          run_interval_seconds: `${currentTask.task_key} interval (sec)`,
        },
      );
    });
    setPendingPluginControlReview({
      changes: [...pluginChanges, ...scheduledTaskChanges],
      payload: mutationPayload,
      requireText: pluginWillBeDisabled ? "disable" : undefined,
      consequence: pluginWillBeDisabled
        ? "Disabling this adapter pauses new adapter-owned work and health execution until it is re-enabled."
        : undefined,
      summary: [
        { label: "Plugin", value: selectedPlugin.service_type },
        {
          label: "Plugin fields",
          value: Object.keys(mutationPayload.plugin || {}).length
            ? Object.keys(mutationPayload.plugin || {}).join(", ")
            : "No direct plugin field changes",
        },
        {
          label: "Scheduled task updates",
          value: scheduledTaskUpdates.length ? String(scheduledTaskUpdates.length) : "0",
        },
      ],
    });
  };
  const openAdapterReview = () => {
    if (!selectedPlugin) {
      return;
    }
    const nextConfig = serializeUiConfig(operatorConfigInput, operatorConfigQuery.data?.config_schema);
    const changedFields = changedConfigFieldCount(operatorConfigQuery.data?.config || {}, nextConfig);
    const rotatingCredential = Boolean(operatorCredentialDirty);
    const adapterChanges = reviewChangeRows(
      operatorConfigQuery.data?.config || {},
      nextConfig,
    );
    if ((operatorConfigQuery.data?.credential_key_id || "default") !== requestedCredentialKeyId) {
      adapterChanges.push({
        label: "Credential key ID",
        before: reviewValue(operatorConfigQuery.data?.credential_key_id || "default"),
        after: reviewValue(requestedCredentialKeyId),
      });
    }
    if (rotatingCredential) {
      adapterChanges.push({
        label: "Credential material",
        before: "Current credential",
        after: "Rotate to new credential",
      });
    }
    logOperatorAction({
      surface: "configuration.plugins",
      action: "save_adapter_connection",
      status: "attempt",
      target: selectedPlugin.service_type,
      details: {
        changed_config_fields: changedFields,
        rotating_credential: rotatingCredential,
      },
    });
    setPendingAdapterReview({
      changes: adapterChanges,
      requireText: rotatingCredential ? "save" : undefined,
      consequence: rotatingCredential
        ? "Saving with new credential material rotates the adapter credential for future connection use."
        : undefined,
      summary: [
        { label: "Plugin", value: selectedPlugin.service_type },
        { label: "Changed config fields", value: String(changedFields) },
        { label: "Credential update", value: rotatingCredential ? "Yes" : "No" },
        { label: "Credential key ID", value: requestedCredentialKeyId },
      ],
    });
  };
  const pluginGroups = [
    { title: "Internal plugins", plugins: internalPlugins },
    { title: "External plugins", plugins: externalPlugins },
  ];

  return (
    <div className="page-stack">
      <PageHeader
        title="Plugins"
        description="Inspect enabled service plugins, health state, credentials, ingredient templates, and shared helper capability contracts."
      />

      <div className="status-grid">
        <MetricCard title="Registered" value={String(servicePlugins.length)} tone={servicePlugins.length ? "healthy" : "unknown"}>
          Plugins in catalog
        </MetricCard>
        <MetricCard title="Enabled" value={String(enabledCount)} tone={enabledCount ? "healthy" : "unknown"}>
          Active service plugins
        </MetricCard>
        <MetricCard title="Internal" value={String(internalCount)} tone={internalCount ? "healthy" : "unknown"}>
          PoundCake workers
        </MetricCard>
        <MetricCard title="Not ready" value={String(pluginHealthSummary.notReady)} tone={pluginHealthSummary.notReady ? "warning" : "healthy"}>
          Initializing or unhealthy
        </MetricCard>
      </div>

      <div className="master-detail">
        <Panel title="Plugin catalog" subtitle={`${servicePlugins.length} plugin(s) registered.`}>
          <div className="list-stack incident-list">
            {servicePlugins.length ? (
              pluginGroups.map((group) => group.plugins.length ? (
                <section className="plugin-catalog-section" key={group.title}>
                  <div className="plugin-catalog-heading">{group.title}</div>
                  <div className="list-stack">
                    {group.plugins.map((plugin) => (
                      <button
                        className={`incident-row ${selectedPlugin?.service_type === plugin.service_type ? "active" : ""}`}
                        key={plugin.service_type}
                        type="button"
                        onClick={() =>
                          startTransition(() => {
                            void navigate(`/config/plugins/${encodeURIComponent(plugin.service_type)}`);
                          })
                        }
                      >
                        <div>
                          <strong>{titleize(plugin.service_type)}</strong>
                          <p>
                            {plugin.plugin_type === "internal_plugin" ? "internal" : "external"} • {formatPluginTier(plugin.plugin_tier)} •{" "}
                            {plugin.ingredient_template_count} ingredient template(s) • {plugin.recipe_template_count} recipe template(s)
                          </p>
                        </div>
                        <div className="feed-meta">
                          {plugin.plugin_type === "external_plugin" ? (
                            <StatusBadge status={plugin.health_status}>{plugin.health_status}</StatusBadge>
                          ) : null}
                          <span>{plugin.enabled ? "enabled" : "disabled"}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null)
            ) : (
              <EmptyState message="No service plugins are registered." />
            )}
          </div>
        </Panel>

        <Panel title="Plugin details" subtitle="Runtime metadata and helper capability visibility.">
          {selectedPlugin ? (
            <div className="detail-stack">
              <section className="detail-hero">
                <div>
                  <div className="eyebrow">Service plugin</div>
                  <h3>{titleize(selectedPlugin.service_type)}</h3>
                  <p>{selectedPlugin.plugin_log_key || selectedPlugin.service_type}</p>
                </div>
                <div className="hero-strip">
                  {selectedPluginIsExternal ? (
                    <>
                      <MetricPill label="Health" value={selectedPlugin.health_status} />
                      <MetricPill label="Credentials" value={selectedPlugin.credential_status} />
                      <MetricPill
                        label="Health interval"
                        value={selectedPlugin.health_check_interval_seconds ? `${selectedPlugin.health_check_interval_seconds}s` : "-"}
                      />
                    </>
                  ) : (
                    <>
                      <MetricPill label="State" value={selectedWorkerState} />
                      <MetricPill label="Run interval" value={selectedPlugin.run_interval_seconds ? `${selectedPlugin.run_interval_seconds}s` : "-"} />
                      {selectedPluginSupportsQueryLimit ? (
                        <MetricPill label="Limit" value={selectedPlugin.query_limit ? String(selectedPlugin.query_limit) : "-"} />
                      ) : null}
                    </>
                  )}
                  <MetricPill label="Type" value={selectedPlugin.plugin_type === "internal_plugin" ? "internal" : "external"} />
                  <MetricPill label="Ingredients" value={String(selectedPlugin.ingredient_template_count)} />
                </div>
              </section>

              {selectedPlugin.config_editable || selectedPluginIsExternal || selectedScheduledTasks.length ? (
                <section className="plugin-config-panel">
                  <div className="panel-head">
                    <div>
                      <h4>Plugin controls</h4>
                      <p>Adjust worker cadence and plugin-owned scheduled task frequencies for the selected registered plugin.</p>
                    </div>
                    <button
                      className="primary-button"
                      disabled={updatePluginMutation.isPending || !canSavePluginPage}
                      type="button"
                      onClick={savePluginConfig}
                    >
                      {updatePluginMutation.isPending ? "Saving..." : "Save changes"}
                    </button>
                  </div>
                  <div className="plugin-config-grid">
                    {selectedPlugin.config_editable ? (
                      <>
                        <FormField label="Worker state" help="Paused internal plugins stop their worker loop but remain registered.">
                          <label className="toggle-row plugin-toggle-field">
                            <input
                              checked={enabledInput}
                              disabled={updatePluginMutation.isPending || !canUpdatePluginConfig}
                              type="checkbox"
                              onChange={(event) => setEnabledInput(event.target.checked)}
                            />
                            <span>{enabledInput ? "Enabled" : "Paused"}</span>
                          </label>
                        </FormField>
                        <FormField label="Run interval seconds" help="How often this internal worker wakes up to inspect its queue.">
                          <input
                            disabled={updatePluginMutation.isPending || !canUpdatePluginConfig}
                            min={1}
                            type="number"
                            value={intervalInput}
                            onChange={(event) => setIntervalInput(event.target.value)}
                          />
                        </FormField>
                      </>
                    ) : null}
                    {selectedPluginIsExternal ? (
                      <FormField label="Adapter state" help="Disabled adapters keep queued work cached until the adapter is enabled or the execution times out.">
                        <label className="toggle-row plugin-toggle-field">
                          <input
                            checked={enabledInput}
                            disabled={updatePluginMutation.isPending || !canUpdatePluginConfig}
                            type="checkbox"
                            onChange={(event) => setEnabledInput(event.target.checked)}
                          />
                          <span>{enabledInput ? "Enabled" : "Disabled"}</span>
                        </label>
                      </FormField>
                    ) : null}
                    {selectedPluginSupportsQueryLimit ? (
                      <FormField label="Query limit">
                        <input
                          disabled={updatePluginMutation.isPending || !canUpdatePluginConfig}
                          min={1}
                          type="number"
                          value={queryLimitInput}
                          onChange={(event) => setQueryLimitInput(event.target.value)}
                        />
                      </FormField>
                    ) : null}
                    {selectedPluginIsExternal ? (
                      <FormField label="Health check interval seconds" help="How often Dishwasher injects this plugin's health check as an order.">
                        <input
                          disabled={updatePluginMutation.isPending || !canUpdatePluginConfig}
                          min={1}
                          type="number"
                          value={healthIntervalInput}
                          onChange={(event) => setHealthIntervalInput(event.target.value)}
                        />
                      </FormField>
                    ) : null}
                  </div>
                  {selectedScheduledTasks.length ? (
                    <div className="scheduled-task-controls">
                      <div className="section-heading compact">
                        <div>
                          <h4>Scheduled tasks</h4>
                          <p>Dishwasher uses these intervals to inject plugin-owned recurring work as orders.</p>
                        </div>
                        <StatusBadge status={canManageScheduledTasks ? "healthy" : "unknown"}>
                          {canManageScheduledTasks ? "operator editable" : "operator only"}
                        </StatusBadge>
                      </div>
                      <div className="scheduled-task-list">
                        {selectedScheduledTasks.map((task) => {
                          const taskInput = scheduledTaskInputs[task.id] || {
                            enabled: task.is_enabled,
                            interval: String(task.run_interval_seconds),
                          };
                          const taskConfigDirty = Boolean(
                            taskInput.enabled !== task.is_enabled ||
                              taskInput.interval.trim() !== String(task.run_interval_seconds),
                          );
                          const canRunTaskNow = Boolean(
                            canManageScheduledTasks &&
                              canUseSavedAdapterState &&
                              (!selectedPluginIsExternal || selectedPlugin.enabled) &&
                              isOperatorRunnableScheduledTask(task) &&
                              !taskConfigDirty &&
                              !updatePluginMutation.isPending &&
                              !runScheduledTaskNowMutation.isPending,
                          );
                          const blockedRunMessage = scheduledTaskRunBlockedMessage({
                            adapterConfigDirty: operatorConfigDirty,
                            canUseSavedAdapterState,
                            pluginEnabled: !selectedPluginIsExternal || Boolean(selectedPlugin.enabled),
                            task,
                            taskConfigDirty,
                          });
                          const runTaskTitle = blockedRunMessage || task.run_now_description;
                          return (
                            <div className="scheduled-task-row" key={task.id}>
                              <div className="scheduled-task-main">
                                <strong>{task.task_key}</strong>
                                <p>
                                  {task.task_type} • {task.service_exec || "plugin task"} • {scheduledTaskStateLabel(task)}
                                </p>
                              </div>
                              <label className="toggle-row scheduled-task-toggle">
                                <input
                                  checked={taskInput.enabled}
                                  disabled={updatePluginMutation.isPending || !canManageScheduledTasks}
                                  type="checkbox"
                                  onChange={(event) =>
                                    setScheduledTaskInputs((current) => ({
                                      ...current,
                                      [task.id]: {
                                        ...taskInput,
                                        enabled: event.target.checked,
                                      },
                                    }))
                                  }
                                />
                                <span>{taskInput.enabled ? "Enabled" : "Paused"}</span>
                              </label>
                              <FormField label="Interval seconds">
                                <input
                                  disabled={updatePluginMutation.isPending || !canManageScheduledTasks}
                                  min={1}
                                  type="number"
                                  value={taskInput.interval}
                                  onChange={(event) =>
                                    setScheduledTaskInputs((current) => ({
                                      ...current,
                                      [task.id]: {
                                        ...taskInput,
                                        interval: event.target.value,
                                      },
                                    }))
                                  }
                                />
                              </FormField>
                              <button
                                className="ghost-button"
                                disabled={
                                  !canRunTaskNow
                                }
                                title={runTaskTitle}
                                type="button"
                                onClick={() => {
                                  if (!canRunTaskNow) {
                                    notify("error", blockedRunMessage || `${scheduledTaskRunActionLabel(task)} is not ready to run.`);
                                    return;
                                  }
                                  runScheduledTaskNowMutation.mutate(task);
                                }}
                              >
                                {scheduledTaskRunActionLabel(task)}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : scheduledTasksQuery.isLoading ? (
                    <div className="helper-card">
                      <strong>Loading scheduled tasks</strong>
                      <p>Checking for plugin-owned scheduled work.</p>
                    </div>
                  ) : null}
                  <div className="plugin-config-footer">
                    {selectedPluginIsExternal ? (
                      <StatusBadge status={selectedPlugin.health_check_enabled === false ? "disabled" : selectedPlugin.health_status}>
                        {selectedPlugin.health_check_enabled === false ? "health disabled" : `health ${selectedPlugin.health_status}`}
                      </StatusBadge>
                    ) : null}
                    {!canUpdatePluginConfig && !canManageScheduledTasks ? (
                      <p>Your role can inspect plugin controls but cannot change them.</p>
                    ) : !pluginConfigDirty && !scheduledTaskConfigDirty ? (
                      <p>No unsaved plugin control changes.</p>
                    ) : (
                      <p>Unsaved plugin control changes.</p>
                    )}
                  </div>
                </section>
              ) : null}

              {selectedPluginIsExternal ? (
                <section className="plugin-config-panel">
                  <div className="panel-head">
                    <div>
                      <h4>Adapter connection</h4>
                      <p>Operator-owned connection settings and the admin-owned Bakery bootstrap credential.</p>
                    </div>
                    <StatusBadge
                      status={
                        canManageAdapterCredentials
                          ? operatorConfigQuery.data?.credential_configured
                            ? "healthy"
                            : "unknown"
                          : "unknown"
                      }
                    >
                      {canManageAdapterCredentials
                        ? operatorConfigQuery.data?.credential_configured
                          ? "bootstrap credential ready"
                          : "bootstrap credential missing"
                        : "operator config"}
                    </StatusBadge>
                  </div>
                  {canManageAdapterConfiguration ? (
                    <>
                      <div className="plugin-config-grid">
                        {operatorConfigFields(operatorConfigQuery.data?.config_schema, operatorConfigInput).map((field) => (
                          <FormField label={field.label} key={field.name}>
                            {field.type === "boolean" ? (
                              <label className="toggle-row plugin-toggle-field">
                                <input
                                  checked={Boolean(operatorConfigInput[field.name])}
                                  disabled={saveOperatorPluginConfigMutation.isPending}
                                  type="checkbox"
                                  onChange={(event) =>
                                    setOperatorConfigInput((current) => ({
                                      ...current,
                                      [field.name]: event.target.checked,
                                    }))
                                  }
                                />
                                <span>{operatorConfigInput[field.name] ? "Enabled" : "Disabled"}</span>
                              </label>
                            ) : (
                              <input
                                disabled={saveOperatorPluginConfigMutation.isPending}
                                type={
                                  field.name.includes("url")
                                    ? "url"
                                    : field.type === "number" || field.type === "integer"
                                      ? "number"
                                      : "text"
                                }
                                value={String(operatorConfigInput[field.name] ?? "")}
                                onChange={(event) =>
                                  setOperatorConfigInput((current) => ({
                                    ...current,
                                    [field.name]: event.target.value,
                                  }))
                                }
                              />
                            )}
                          </FormField>
                        ))}
                        {canEditAdapterCredentials ? (
                          <>
                            <FormField
                              label={credentialSlotLabel(operatorConfigQuery.data?.credential_type)}
                              help={credentialSlotHelp(operatorConfigQuery.data?.credential_type)}
                            >
                              <input
                                autoComplete="off"
                                disabled={saveOperatorPluginConfigMutation.isPending}
                                name={`credential-key-id-${operatorConfigQuery.data?.credential_type || "adapter"}`}
                                value={operatorCredentialKeyIdInput}
                                onChange={(event) => {
                                  setOperatorCredentialTouched(true);
                                  setOperatorCredentialKeyIdInput(event.target.value);
                                }}
                              />
                            </FormField>
                            {credentialPayloadFields(
                              editableOperatorCredentialRequirements,
                              operatorConfigQuery.data?.credential_type,
                            ).length === 1 ? (
                              <>
                                <FormField label="Credential field">
                                  <select
                                    disabled={saveOperatorPluginConfigMutation.isPending}
                                    name={`credential-field-${operatorConfigQuery.data?.credential_type || "adapter"}`}
                                    value={operatorCredentialField}
                                    onChange={(event) => {
                                      setOperatorCredentialTouched(true);
                                      setOperatorCredentialField(event.target.value);
                                    }}
                                  >
                                    {credentialFieldOptions(operatorConfigQuery.data?.credential_type).map((option) => (
                                      <option value={option.value} key={option.value}>{option.label}</option>
                                    ))}
                                  </select>
                                </FormField>
                                <FormField label={credentialValueLabel(operatorConfigQuery.data?.credential_type)}>
                                  <input
                                    autoComplete="new-password"
                                    disabled={
                                      saveOperatorPluginConfigMutation.isPending ||
                                      !operatorConfigQuery.data?.credential_type
                                    }
                                    name={`credential-value-${operatorConfigQuery.data?.credential_type || "adapter"}`}
                                    placeholder={operatorConfigQuery.data?.credential_configured ? "Leave blank to keep existing" : ""}
                                    type="password"
                                    value={operatorCredentialInput}
                                    onFocus={() => setOperatorCredentialTouched(true)}
                                    onChange={(event) => setOperatorCredentialInput(event.target.value)}
                                  />
                                </FormField>
                              </>
                            ) : (
                              credentialPayloadFields(
                                editableOperatorCredentialRequirements,
                                operatorConfigQuery.data?.credential_type,
                              ).map((field) => (
                                <FormField label={field.label} help={field.help} key={field.name}>
                                  <input
                                    autoComplete="new-password"
                                    disabled={saveOperatorPluginConfigMutation.isPending}
                                    name={`credential-${operatorConfigQuery.data?.credential_type || "adapter"}-${field.name}`}
                                    placeholder={operatorConfigQuery.data?.credential_configured ? "Leave blank to keep existing" : ""}
                                    type="password"
                                    value={operatorCredentialInputs[field.name] || ""}
                                    onFocus={() => setOperatorCredentialTouched(true)}
                                    onChange={(event) =>
                                      setOperatorCredentialInputs((current) => ({
                                        ...current,
                                        [field.name]: event.target.value,
                                      }))
                                    }
                                  />
                                </FormField>
                              ))
                            )}
                          </>
                        ) : null}
                      </div>
                      <div className="plugin-action-row">
                        <button
                          className="primary-button"
                          disabled={!canSaveOperatorPluginConfig || saveOperatorPluginConfigMutation.isPending}
                          type="button"
                          onClick={openAdapterReview}
                        >
                          {saveOperatorPluginConfigMutation.isPending ? "Saving..." : "Save"}
                        </button>
                      </div>
                    </>
                  ) : null}
                  <div className="plugin-config-footer">
                    <p>
                      {canManageAdapterConfiguration
                        ? operatorConfigDirty || operatorCredentialDirty
                          ? "Unsaved adapter connection changes."
                          : "No unsaved adapter connection changes."
                        : "Only operators can view and change adapter connection settings."}
                    </p>
                  </div>
                </section>
              ) : null}

              <div className="kv-grid">
                <KeyValue label="Service type" value={selectedPlugin.service_type} />
                <KeyValue label="Short ID" value={selectedPlugin.plugin_short_id || "-"} />
                <KeyValue label="Type" value={selectedPlugin.plugin_type} />
                <KeyValue label="Tier" value={formatPluginTier(selectedPlugin.plugin_tier)} />
                <KeyValue label="Enabled" value={String(selectedPlugin.enabled)} />
                <KeyValue label="Run interval" value={selectedPlugin.run_interval_seconds ? `${selectedPlugin.run_interval_seconds} seconds` : "-"} />
                {selectedPluginSupportsQueryLimit ? (
                  <KeyValue label="Query limit" value={selectedPlugin.query_limit ? String(selectedPlugin.query_limit) : "-"} />
                ) : null}
                {selectedPluginIsExternal ? (
                  <>
                    <KeyValue label="Latency" value={selectedPlugin.health_latency_ms === null || selectedPlugin.health_latency_ms === undefined ? "-" : `${selectedPlugin.health_latency_ms} ms`} />
                    <KeyValue label="Consecutive failures" value={String(selectedPlugin.consecutive_failures)} />
                    <KeyValue label="Health order" value={selectedPlugin.health_check_order_id ? `#${selectedPlugin.health_check_order_id}` : "-"} />
                    <KeyValue label="Health task" value={selectedPlugin.health_check_task_id ? `#${selectedPlugin.health_check_task_id}` : "-"} />
                    <KeyValue label="Health interval" value={selectedPlugin.health_check_interval_seconds ? `${selectedPlugin.health_check_interval_seconds} seconds` : "-"} />
                    <KeyValue label="Health state" value={selectedPlugin.health_check_state || "idle"} />
                    <KeyValue label="Last health check" value={formatLongDate(selectedPlugin.last_health_check_at)} />
                    <KeyValue label="Last healthy check" value={formatLongDate(selectedPlugin.last_success_at)} />
                    <KeyValue label="Next health check" value={formatLongDate(selectedPlugin.next_health_check_at)} />
                    <KeyValue label="Last credential bootstrap" value={formatLongDate(selectedPlugin.last_credential_bootstrap_at)} />
                    <KeyValue label="Last credential rotation" value={formatLongDate(selectedPlugin.last_credential_rotation_at)} />
                    <KeyValue label="Helper available" value={String(selectedPlugin.helper_available)} />
                  </>
                ) : (
                  <>
                    <KeyValue label="State" value={selectedWorkerState} />
                    <KeyValue label="Ingredients" value={String(selectedPlugin.ingredient_template_count)} />
                    <KeyValue label="Recipes" value={String(selectedPlugin.recipe_template_count)} />
                  </>
                )}
              </div>

              <DetailList>
                <DetailRow label="Status message" value={selectedPlugin.status_message || "-"} />
                {selectedPluginIsExternal ? (
                  <>
                    <DetailRow label="Health message" value={selectedPlugin.health_message || "-"} />
                    <DetailRow label="Health error" value={selectedPlugin.health_error_code || "-"} />
                    <DetailRow label="Credential error" value={selectedPlugin.credential_error || "-"} />
                  </>
                ) : null}
              </DetailList>

              {selectedPluginIsExternal ? (
                <div className="grid-two">
                  <HelperCapabilityPanel
                    title="Provided helpers"
                    emptyMessage="This plugin does not expose shared helper capabilities."
                    capabilities={selectedPlugin.helper_capabilities}
                  />
                  <HelperRequirementPanel
                    required={selectedPlugin.required_helper_capabilities}
                    missing={selectedPlugin.missing_helper_capabilities}
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <EmptyState message="Select a plugin to inspect its registration details." />
          )}
        </Panel>
      </div>
      {pendingPluginControlReview ? (
        <ReviewChangesDialog
          changes={pendingPluginControlReview.changes}
          confirmLabel="Save plugin changes"
          consequence={pendingPluginControlReview.consequence}
          impact="These plugin control changes affect runtime scheduling and adapter state immediately after save."
          isPending={updatePluginMutation.isPending}
          onCancel={() => setPendingPluginControlReview(null)}
          onConfirm={() => updatePluginMutation.mutate(pendingPluginControlReview.payload)}
          pendingLabel="Saving..."
          requireText={pendingPluginControlReview.requireText}
          summary={pendingPluginControlReview.summary}
          title="Review plugin control changes"
          verificationHint="Check Plugins and scheduled task status after save to confirm the adapter cadence and health state you expect."
        />
      ) : null}
      {pendingAdapterReview ? (
        <ReviewChangesDialog
          changes={pendingAdapterReview.changes}
          confirmLabel="Save adapter connection"
          consequence={pendingAdapterReview.consequence}
          impact="Saved adapter connection changes are used by future plugin connection tests and runtime work."
          isPending={saveOperatorPluginConfigMutation.isPending}
          onCancel={() => setPendingAdapterReview(null)}
          onConfirm={() => saveOperatorPluginConfigMutation.mutate()}
          pendingLabel="Saving..."
          requireText={pendingAdapterReview.requireText}
          summary={pendingAdapterReview.summary}
          title="Review adapter connection changes"
          verificationHint="Run a connection test or verify plugin health after save if this adapter is already active."
        />
      ) : null}
    </div>
  );
}

function HelperCapabilityPanel({
  title,
  capabilities,
  emptyMessage,
}: {
  title: string;
  capabilities: string[];
  emptyMessage: string;
}) {
  return (
    <div className="helper-card">
      <strong>{title}</strong>
      {capabilities.length ? (
        <div className="chip-list">
          {capabilities.map((capability) => (
            <span className="mini-chip" key={capability}>{capability}</span>
          ))}
        </div>
      ) : (
        <p>{emptyMessage}</p>
      )}
    </div>
  );
}

function HelperRequirementPanel({
  required,
  missing,
}: {
  required: Record<string, string[]>;
  missing: Record<string, string[]>;
}) {
  const providerNames = Array.from(new Set([...Object.keys(required), ...Object.keys(missing)])).sort();

  return (
    <div className="helper-card">
      <strong>Required helpers</strong>
      {providerNames.length ? (
        <div className="helper-requirement-list">
          {providerNames.map((provider) => (
            <div className="helper-requirement-row" key={provider}>
              <div>
                <span>{titleize(provider)}</span>
                <div className="chip-list">
                  {(required[provider] || []).map((capability) => (
                    <span className="mini-chip" key={`${provider}-${capability}`}>{capability}</span>
                  ))}
                </div>
              </div>
              {(missing[provider] || []).length ? (
                <StatusBadge status="unhealthy">missing {(missing[provider] || []).length}</StatusBadge>
              ) : (
                <StatusBadge status="healthy">satisfied</StatusBadge>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p>No helper dependencies declared.</p>
      )}
    </div>
  );
}

function summarizeDishIngredients(
  ingredients: Array<Pick<DishIngredientStatusRecord, "service_exec_status" | "service_exec_run_time">>,
) {
  const statuses = ingredients.map((ingredient) => ingredient.service_exec_status).filter(Boolean);
  const terminalRank = ["errored", "failed", "timeout", "canceled", "running", "dispatched", "pending", "succeeded"];
  const status =
    terminalRank.find((candidate) => statuses.includes(candidate)) ||
    statuses[0] ||
    "";
  const runTime = ingredients.reduce<number | null>((total, ingredient) => {
    if (ingredient.service_exec_run_time === null || ingredient.service_exec_run_time === undefined) {
      return total;
    }
    return (total || 0) + ingredient.service_exec_run_time;
  }, null);
  return {
    status,
    runTime,
  };
}

function displayDishStatus(
  dish: DishStatusRecord,
  ingredientSummary?: ReturnType<typeof summarizeDishIngredients>,
): string {
  return (
    dish.dish_exec_status ||
    ingredientSummary?.status ||
    (dish.processing_status === "complete" ? "succeeded" : dish.processing_status) ||
    "pending"
  );
}

function displayDishDuration(
  dish: DishStatusRecord,
  ingredientSummary?: ReturnType<typeof summarizeDishIngredients>,
): string {
  const duration =
    dish.work_execution_time_secs ??
    ingredientSummary?.runTime ??
    dish.run_time_secs ??
    elapsedSeconds(dish.started_at, dish.completed_at);
  return duration === null ? "Pending" : `${duration}s`;
}

function displayDishWallTime(dish: DishStatusRecord): string {
  const duration = dish.run_time_secs ?? elapsedSeconds(dish.started_at, dish.completed_at);
  return duration === null ? "Pending" : `${duration}s`;
}

function elapsedSeconds(start?: string | null, end?: string | null): number | null {
  if (!start || !end) {
    return null;
  }
  const startTime = new Date(start).getTime();
  const endTime = new Date(end).getTime();
  if (Number.isNaN(startTime) || Number.isNaN(endTime) || endTime < startTime) {
    return null;
  }
  return Math.max(0, Math.round((endTime - startTime) / 1000));
}

function OrdersPage() {
  const { orderId } = useParams();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState("");
  const [orderTypeFilter, setOrderTypeFilter] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);

  const incidentsQuery = useQuery({
    queryKey: ["incidents"],
    queryFn: () => apiGet(
      "/api/v1/orders/status?limit=100&order_scope=operator",
      orderStatusRecordArraySchema,
    ),
  });

  const selectedId = orderId ? Number(orderId) : null;
  const selectedFromRoute = selectedId && incidentsQuery.data
    ? incidentsQuery.data.find((item) => item.id === selectedId)
    : undefined;

  const selectedIncidentQuery = useQuery({
    queryKey: ["incident", selectedId],
    enabled: Boolean(selectedId) && Boolean(incidentsQuery.data) && !selectedFromRoute,
    queryFn: () => apiGet(`/api/v1/orders/${selectedId}/status`, orderStatusRecordSchema),
  });

  const incidentRows = incidentsQuery.data || [];
  const filtered = incidentRows.filter((incident) => {
    if (statusFilter && incident.processing_status !== statusFilter) {
      return false;
    }
    if (orderTypeFilter && incident.order_type !== orderTypeFilter) {
      return false;
    }
    if (!deferredSearch) {
      return true;
    }
    const haystack = [
      incident.alert_group_name,
      incident.instance,
      incident.severity,
      incident.req_id,
      incident.order_type,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(deferredSearch.toLowerCase());
  });

  const activeSelection = selectedFromRoute || selectedIncidentQuery.data || filtered[0];
  const timelineTargetId = activeSelection?.id || selectedId;
  const timelineQuery = useQuery({
    queryKey: ["incident-timeline", timelineTargetId],
    enabled: Boolean(timelineTargetId),
    queryFn: () => apiGet(`/api/v1/orders/${timelineTargetId}/timeline`, incidentTimelineResponseSchema),
  });

  useEffect(() => {
    if (!selectedId && activeSelection) {
      startTransition(() => {
        navigate(`/incidents/${activeSelection.id}`, { replace: true });
      });
    }
  }, [activeSelection, navigate, selectedId]);

  if (incidentsQuery.isLoading) {
    return <PageLoading message="Loading incidents and current workflow state." />;
  }

  if (incidentsQuery.isError || !incidentsQuery.data) {
    return <PageError message={getErrorMessage(incidentsQuery.error)} />;
  }

  return (
    <div className="page-stack">
      <PageHeader
        title="Incidents"
        description="Track live alert incidents, drill into workflow progress, and see every communication route tied to the incident."
      />

      <div className="toolbar">
        <label>
          Lifecycle
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="">All</option>
            {INCIDENT_STATUS_FILTERS.map((status) => (
              <option key={status.value} value={status.value}>{status.label}</option>
            ))}
          </select>
        </label>
        <label>
          Source
          <select value={orderTypeFilter} onChange={(event) => setOrderTypeFilter(event.target.value)}>
            <option value="">All</option>
            <option value="webhook_alert">Alert-based</option>
            <option value="scheduled_task">System-scheduled</option>
            <option value="manual">Manual</option>
          </select>
        </label>
        <label className="toolbar-search">
          Search
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Alert name, instance, request id, source"
          />
        </label>
      </div>

      <div className="master-detail">
        <Panel title="Incident queue" subtitle={`${filtered.length} incidents in view.`}>
          <div className="list-stack incident-list">
            {filtered.length ? (
              filtered.map((incident) => (
                <button
                  className={`incident-row ${timelineTargetId === incident.id ? "active" : ""}`}
                  key={incident.id}
                  type="button"
                  onClick={() =>
                    startTransition(() => {
                      void navigate(`/incidents/${incident.id}`);
                    })
                  }
                >
                  <div>
                    <strong>{incident.alert_group_name}</strong>
                    <p>
                      {titleize(incident.order_type)} • {incident.instance || "No instance"} •{" "}
                      {incident.severity || "unknown severity"} • {incident.communication_route_count} route(s)
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={incident.processing_status}>{incident.processing_status}</StatusBadge>
                    <span>{formatDate(incident.updated_at)}</span>
                  </div>
                </button>
              ))
            ) : (
              <EmptyState message="No incidents match the current filters." />
            )}
          </div>
        </Panel>

        <Panel title="Incident drilldown" subtitle="Status, ticketing, chat routes, and full timeline in one place.">
          {!timelineTargetId ? (
            <EmptyState message="Select an incident to inspect its current state." />
          ) : timelineQuery.isLoading || selectedIncidentQuery.isLoading ? (
            <EmptyState message="Select an incident to inspect its current state." />
          ) : timelineQuery.isError || selectedIncidentQuery.isError || !timelineQuery.data ? (
            <PageError message={getErrorMessage(timelineQuery.error || selectedIncidentQuery.error)} compact />
          ) : (
            <IncidentDetail
              data={timelineQuery.data as IncidentTimelineResponse}
              highlightedCommunicationId={searchParams.get("communication") || undefined}
              highlightedDishId={searchParams.get("dish") || undefined}
            />
          )}
        </Panel>
      </div>
    </div>
  );
}

function IncidentDetail({
  data,
  highlightedCommunicationId,
  highlightedDishId,
}: {
  data: IncidentTimelineResponse;
  highlightedCommunicationId?: string;
  highlightedDishId?: string;
}) {
  const order = data.order;
  const navigate = useNavigate();
  const principal = usePrincipal();
  const canEditSuppressions = canManageSuppressions(principal);
  const providerDetails = useCommunicationProviderDetails();
  const commsQuery = useQuery({
    queryKey: ["incident-communications", order.id],
    queryFn: () =>
      apiGet("/api/v1/communications/activity/status?limit=200", communicationActivityStatusRecordArraySchema),
  });
  const routes = (commsQuery.data || []).filter(
    (item) => item.reference_type === "incident" && item.reference_id === String(order.id),
  );
  const ticketRoutes = routes.filter((item) => isTicketingChannel(item.channel));
  const notificationRoutes = routes.filter((item) => !isTicketingChannel(item.channel));
  const summary = incidentSummary(order);
  const description = incidentDescription(order);
  const resource = incidentPrimaryResource(order);
  const scopeFields = incidentScopeFields(order);
  const detailLinks = incidentLinks(order);
  const labelEntries = incidentVisibleLabelEntries(order);
  const orderLabels = Object.entries(order.labels || {}).filter(([, value]) => value !== null && value !== "");

  return (
    <div className="detail-stack">
      <section className="detail-hero">
        <div>
          <div className="eyebrow">Incident #{order.id}</div>
          <h3>{order.alert_group_name}</h3>
          <p>
            {resource} • {order.severity || "unknown severity"} • started{" "}
            {formatLongDate(order.starts_at)}
          </p>
        </div>
        <div className="drilldown-status-list">
          <StatusListItem label="Source" value={titleize(order.order_type)} />
          <StatusListItem label="Lifecycle" value={order.processing_status} />
          <StatusListItem label="Alert state" value={order.alert_status} />
          <StatusListItem label="Workflow" value={order.remediation_outcome} />
          <StatusListItem label="Routes" value={String(routes.length || order.communication_route_count)} />
        </div>
      </section>

      <div className="kv-grid">
        <KeyValue label="Request ID" value={order.req_id} />
        <KeyValue label="Counter" value={String(order.counter)} />
        <KeyValue label="Auto-close eligible" value={String(order.auto_close_eligible)} />
        <KeyValue label="Clear deadline" value={formatLongDate(order.clear_deadline_at)} />
      </div>

      {order.processing_status === "waiting_clear" ? (
        <div className="helper-card">
          <strong>Alert is still firing</strong>
          <p>
            PoundCake is waiting for Alertmanager to report this incident as cleared. Use the
            alert details below to investigate the affected resource.
          </p>
        </div>
      ) : null}

      <section className="alert-context">
        <div className="section-heading">
          <h4>Alert details</h4>
          <p>Prometheus labels, annotations, and source links carried by the incident.</p>
        </div>
        <div className="alert-context-grid">
          <div className="alert-context-main">
            <strong>{summary}</strong>
            <p>{description || "No alert description was provided by the source alert."}</p>
          </div>
          <div className="scope-grid">
            {scopeFields.map((field) => (
              <KeyValue key={field.label} label={field.label} value={field.value} />
            ))}
          </div>
        </div>
        {detailLinks.length ? (
          <div className="link-list">
            {detailLinks.map((link) => (
              <a href={link.url} key={`${link.label}-${link.url}`} rel="noreferrer" target="_blank">
                {link.label}
              </a>
            ))}
          </div>
        ) : null}
        {labelEntries.length ? (
          <div className="label-chip-list">
            {labelEntries.map((entry) => (
              <span className="label-chip" key={entry.key}>
                <span>{entry.key}</span>
                <strong>{entry.value}</strong>
              </span>
            ))}
          </div>
        ) : null}
      </section>

      <section>
        <div className="section-heading">
          <h4>Communication routes</h4>
          <p>Ticketing and chat delivery status for this incident.</p>
        </div>
        {order.processing_status === "waiting_ticket_close" ? (
          <div className="helper-card">
            <strong>Incident closure is waiting on ticketing routes</strong>
            <p>
              PoundCake only uses ticketing routes to decide whether this incident is still waiting
              for close confirmation. Chat and notification routes stay visible here, but they do
              not block incident completion.
            </p>
          </div>
        ) : null}
        {commsQuery.isLoading ? (
          <EmptyState message="Loading communication routes." />
        ) : routes.length ? (
          <div className="route-sections">
            <CommunicationRouteSection
              emptyMessage="No ticketing routes are tracked for this incident."
              highlightedCommunicationId={highlightedCommunicationId}
              providerDetails={providerDetails}
              routes={ticketRoutes}
              subtitle="These routes can keep the incident open until the external ticket is closed."
              title="Ticketing routes"
            />
            <CommunicationRouteSection
              emptyMessage="No chat or notification routes are tracked for this incident."
              highlightedCommunicationId={highlightedCommunicationId}
              providerDetails={providerDetails}
              routes={notificationRoutes}
              subtitle="These routes are tracked for delivery history and debugging, but they do not block incident completion."
              title="Chat / notification routes"
            />
          </div>
        ) : (
          <EmptyState message="No communication routes are tracked for this incident yet." />
        )}
      </section>

      <section>
        <div className="section-heading">
          <h4>Alert labels</h4>
          <p>
            These source labels can be copied into suppression matchers to cover related alerts, such as a host or cluster during planned maintenance.
          </p>
        </div>
        {orderLabels.length ? (
          <div className="order-label-list">
            {orderLabels.map(([key, value]) => (
              <div className="order-label-row" key={key}>
                <div>
                  <strong>{key}</strong>
                  <p>{String(value)}</p>
                </div>
                {canEditSuppressions ? (
                  <button
                    className="ghost-button"
                    type="button"
                    onClick={() => {
                      const next = new URLSearchParams();
                      next.set("label_key", key);
                      next.set("label_value", String(value));
                      next.set("name", `${order.alert_group_name} (${key})`);
                      next.set(
                        "reason",
                        `Suppression prepared from incident #${order.id} using label ${key}=${String(value)}`,
                      );
                      navigate(`/suppressions?${next.toString()}`);
                    }}
                  >
                    Create suppression
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <EmptyState message="This incident did not include alert labels." />
        )}
      </section>

      <section>
        <div className="section-heading">
          <h4>Timeline</h4>
          <p>Workflow tasks, communication updates, and order state transitions in chronological order.</p>
        </div>
        {highlightedDishId ? (
          <div className="helper-card">
            <strong>Selected workflow run</strong>
            <p>Timeline events related to workflow run #{highlightedDishId} are highlighted below.</p>
          </div>
        ) : null}
        <div className="timeline">
          {data.events.map((event, index) => (
            <div
              className={`timeline-row ${
                isTimelineEventHighlighted(event, highlightedCommunicationId, highlightedDishId) ? "highlighted" : ""
              }`}
              key={`${event.event_type}-${index}-${event.timestamp}`}
            >
              <div className="timeline-dot" />
              <div className="timeline-body">
                <div className="timeline-head">
                  <strong>{event.title}</strong>
                  <div className="feed-meta">
                    <StatusBadge status={event.status}>{event.status}</StatusBadge>
                    <span>{formatDate(event.timestamp)}</span>
                  </div>
                </div>
                <p>{titleize(event.event_type)}</p>
                {Object.keys(event.details || {}).length > 0 ? (
                  <pre className="json-block">{compactJson(event.details)}</pre>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function CommunicationRoutesPage() {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [channelFilter, setChannelFilter] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const deferredSearch = useDeferredValue(search);

  const providerDetails = useCommunicationProviderDetails();
  const query = useQuery({
    queryKey: ["communications-activity"],
    queryFn: () =>
      apiGet(
        "/api/v1/communications/activity/status?limit=200",
        communicationActivityStatusRecordArraySchema,
      ),
  });

  if (query.isLoading) {
    return <PageLoading message="Loading ticketing and chat delivery history." />;
  }

  if (query.isError || !query.data) {
    return <PageError message={getErrorMessage(query.error)} />;
  }

  const rows = query.data.filter((item) => {
    if (statusFilter && statusFilter !== (item.remote_state || item.lifecycle_state || "")) {
      return false;
    }
    if (channelFilter && channelFilter !== item.channel) {
      return false;
    }
    if (!deferredSearch) {
      return true;
    }
    const haystack = [
      item.reference_name,
      item.destination,
      item.channel,
      item.reference_id,
      item.reference_type,
      item.remote_state,
      item.lifecycle_state,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(deferredSearch.toLowerCase());
  });

  const selected = rows.find((item) => item.communication_id === selectedId) || rows[0];
  const channels = Array.from(new Set(query.data.map((item) => item.channel))).sort();

  return (
    <div className="page-stack">
      <PageHeader
        title="Communications"
        description="Delivery history for ticketing and chat channels."
      />
      <div className="toolbar">
        <label>
          Channel
          <select value={channelFilter} onChange={(event) => setChannelFilter(event.target.value)}>
            <option value="">All</option>
            {channels.map((channel) => (
              <option value={channel} key={channel}>
                {titleize(channel)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="">All</option>
            {Array.from(new Set(query.data.map((item) => item.remote_state || item.lifecycle_state || "unknown"))).map((status) => (
              <option value={status} key={status}>
                {status}
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-search">
          Search
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Destination, channel, incident" />
        </label>
      </div>

      <div className="master-detail">
        <Panel title="Outbound history" subtitle={`${rows.length} records in view.`}>
          <div className="list-stack incident-list">
            {rows.map((item) => (
              <button
                className={`incident-row ${selected?.communication_id === item.communication_id ? "active" : ""}`}
                key={item.communication_id}
                type="button"
                onClick={() => setSelectedId(item.communication_id)}
              >
                <div>
                  <strong>{item.reference_name || item.reference_id}</strong>
                  <p>
                    {titleize(item.channel)} • {item.destination || "No destination"} •{" "}
                    {(item.remote_state || item.lifecycle_state || "unknown").replace(/_/g, " ")}
                  </p>
                </div>
                <div className="feed-meta">
                  <StatusBadge status={item.remote_state || item.lifecycle_state}>
                    {item.remote_state || item.lifecycle_state || "unknown"}
                  </StatusBadge>
                  <span>{formatDate(item.updated_at)}</span>
                </div>
              </button>
            ))}
          </div>
        </Panel>

        <Panel title="Selected route" subtitle="Current delivery status and last update.">
          {selected ? (
            <div className="detail-stack">
              <DetailList>
                <DetailRow label="Reference name" value={selected.reference_name || selected.reference_id} />
                <DetailRow label="Reference type" value={selected.reference_type} />
                <DetailRow label="Reference ID" value={selected.reference_id} />
                <DetailRow label="Channel" value={titleize(selected.channel)} />
                <DetailRow label="Destination" value={selected.destination || "-"} />
                <DetailRow label="Route kind" value={isTicketingChannel(selected.channel) ? "Ticketing" : "Notification"} />
                <DetailRow label="Lifecycle state" value={selected.lifecycle_state || "-"} />
                <DetailRow label="Remote state" value={selected.remote_state || "-"} />
                <DetailRow label="Last update" value={formatLongDate(selected.updated_at)} />
              </DetailList>
              <CommunicationProviderDetail detail={providerDetails?.get(selected.communication_id)} />
            </div>
          ) : (
            <EmptyState message="Select a communication record to inspect it." />
          )}
        </Panel>
      </div>
    </div>
  );
}

function SuppressionsPage() {
  const notify = useToast();
  const principal = usePrincipal();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [pendingCancellation, setPendingCancellation] = useState<SuppressionStatusRecord | null>(null);
  const canEdit = canManageSuppressions(principal);
  const prefillMatcherKey = searchParams.get("label_key") || "";
  const prefillMatcherValue = searchParams.get("label_value") || "";
  const prefillName = searchParams.get("name") || "";
  const prefillReason = searchParams.get("reason") || "";
  const hasPrefill = Boolean(prefillMatcherKey && prefillMatcherValue);

  const suppressionsQuery = useQuery({
    queryKey: ["suppressions-status"],
    queryFn: () => apiGet("/api/v1/suppressions/status?limit=100", suppressionStatusRecordArraySchema),
  });
  const recipesQuery = useQuery({
    queryKey: ["suppression-recipes"],
    queryFn: () => apiGet("/api/v1/recipes/status?limit=500", recipeStatusRecordArraySchema),
  });

  const form = useForm<z.infer<typeof suppressionSchema>>({
    resolver: zodResolver(suppressionSchema),
    defaultValues: suppressionFormDefaults({
      name: prefillName,
      reason: prefillReason,
      matcher_key: prefillMatcherKey,
      matcher_value: prefillMatcherValue,
    }),
  });
  const matcherFields = useFieldArray({
    control: form.control,
    name: "matchers",
  });
  const suppressionScope = form.watch("scope");
  const suppressionEndsMode = form.watch("ends_mode");
  const recipeNameOptions = (recipesQuery.data || [])
    .map((recipe) => recipe.name)
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right));

  useEffect(() => {
    form.reset(
      suppressionFormDefaults({
        name: prefillName,
        reason: prefillReason,
        matcher_key: prefillMatcherKey,
        matcher_value: prefillMatcherValue,
      }),
    );
  }, [form, prefillMatcherKey, prefillMatcherValue, prefillName, prefillReason]);

  const createMutation = useMutation({
    mutationFn: async (values: z.infer<typeof suppressionSchema>) => {
      const request = suppressionCreateRequestSchema.parse({
        name: values.name,
        reason: values.reason || null,
        starts_at: datetimeLocalToUtcIso(values.starts_at),
        ends_at: values.ends_mode === "until_canceled"
          ? PERMANENT_SUPPRESSION_ENDS_AT
          : datetimeLocalToUtcIso(values.ends_at || ""),
        scope: values.scope,
        created_by: "ui-v2",
        summary_ticket_enabled: values.summary_ticket_enabled,
        matchers: values.scope === "matchers"
          ? values.matchers.map((matcher) => ({
              label_key: matcher.label_key,
              operator: matcher.operator,
              value: matcher.value || null,
            }))
          : [],
      });
      return apiPost("/api/v1/suppressions", operatorActionAcceptedResponseSchema, request);
    },
    onSuccess: async (result) => {
      notify("success", `Suppression create order ${result.order_id} accepted.`);
      if (hasPrefill) {
        const next = new URLSearchParams(searchParams);
        next.delete("label_key");
        next.delete("label_value");
        next.delete("name");
        next.delete("reason");
        setSearchParams(next, { replace: true });
      } else {
        form.reset(suppressionFormDefaults());
      }
      await queryClient.invalidateQueries({ queryKey: ["suppressions-status"] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });

  const cancelMutation = useMutation({
    mutationFn: (suppression: { id: number; name: string }) => {
      logOperatorAction({
        surface: "operations.suppressions",
        action: "cancel_suppression",
        status: "attempt",
        target: String(suppression.id),
        details: { name: suppression.name },
      });
      return apiPost(`/api/v1/suppressions/${suppression.id}/cancel`, operatorActionAcceptedResponseSchema);
    },
    onSuccess: async (result, suppression) => {
      logOperatorAction({
        surface: "operations.suppressions",
        action: "cancel_suppression",
        status: "success",
        target: String(suppression.id),
        details: { name: suppression.name, order_id: result.order_id },
      });
      notify("success", `Suppression cancel order ${result.order_id} accepted.`);
      setPendingCancellation(null);
      await queryClient.invalidateQueries({ queryKey: ["suppressions-status"] });
    },
    onError: (error, suppression) => {
      logOperatorAction({
        surface: "operations.suppressions",
        action: "cancel_suppression",
        status: "failure",
        target: suppression ? String(suppression.id) : undefined,
        details: {
          name: suppression?.name || null,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  if (suppressionsQuery.isLoading) {
    return <PageLoading message="Loading suppression windows and impact status." />;
  }

  if (suppressionsQuery.isError || !suppressionsQuery.data) {
    return <PageError message={getErrorMessage(suppressionsQuery.error)} />;
  }

  const focusedId = searchParams.get("suppression");
  const currentSuppressions = suppressionsQuery.data.filter(
    (item) => item.status === "active" || item.status === "scheduled",
  );
  const pastSuppressions = suppressionsQuery.data.filter(
    (item) => item.status === "expired" || item.status === "canceled",
  );

  return (
    <div className="page-stack">
      <PageHeader
        title="Suppressions"
        description="Manage Alertmanager-backed suppression windows and see which silences are active, scheduled, or already expired."
      />

      <Panel
        title="Create suppression"
        subtitle="Create an Alertmanager silence through PoundCake with clear matchers and dates."
      >
        {!canEdit ? (
          <div className="helper-card">
            <strong>Read-only access</strong>
            <p>Your role can review suppressions but cannot create or cancel them.</p>
          </div>
        ) : null}
        {hasPrefill ? (
          <div className="helper-card">
            <strong>Prefilled from order labels</strong>
            <p>
              This draft matcher came from an order label. You can keep the exact match or adjust it before creating the suppression.
            </p>
            <div className="chip-list">
              <span className="mini-chip">{prefillMatcherKey}</span>
              <span className="mini-chip">{prefillMatcherValue}</span>
            </div>
          </div>
        ) : null}
        <form className="form-stack" onSubmit={form.handleSubmit((values) => createMutation.mutate(values))}>
          <fieldset disabled={!canEdit}>
            <FormField label="Suppression name" help="Use a human-readable maintenance or outage label.">
              <input {...form.register("name")} placeholder="Database maintenance" />
              <FieldError message={form.formState.errors.name?.message} />
            </FormField>
            <FormField label="Reason" help="Explain why alerts are being suppressed and who requested it.">
              <textarea {...form.register("reason")} rows={3} />
            </FormField>
            <div className="suppression-schedule-grid">
              <FormField label="Starts at" help="Start of the suppression window in local time.">
                <input type="datetime-local" {...form.register("starts_at")} />
                <FieldError message={form.formState.errors.starts_at?.message} />
              </FormField>
              <FormField label="Ends at" help="End of the suppression window in local time. Choose until canceled for standing suppressions.">
                <input
                  disabled={suppressionEndsMode === "until_canceled"}
                  type="datetime-local"
                  {...form.register("ends_at")}
                />
                <FieldError message={form.formState.errors.ends_at?.message} />
              </FormField>
              <div className="form-field">
                <span className="field-label">Duration</span>
                <label className="toggle-row checkbox-card">
                  <input
                    checked={suppressionEndsMode === "until_canceled"}
                    type="checkbox"
                    onChange={(event) => {
                      form.setValue("ends_mode", event.target.checked ? "until_canceled" : "at_time", {
                        shouldDirty: true,
                        shouldValidate: true,
                      });
                      if (event.target.checked) {
                        form.clearErrors("ends_at");
                      }
                    }}
                  />
                  <span>Until canceled</span>
                </label>
              </div>
            </div>
            <div className="grid-two">
              <FormField label="Scope" help="Matcher scope targets alerts by label. All suppresses every alert for the window.">
                <select {...form.register("scope")}>
                  <option value="matchers">Matchers</option>
                  <option value="all">All</option>
                </select>
              </FormField>
              <FormField label="Summary communication" help="Enable this when you want the suppression lifecycle summarized into a ticket.">
                <label className="toggle-row">
                  <input type="checkbox" {...form.register("summary_ticket_enabled")} />
                  <span>Send summary communication</span>
                </label>
              </FormField>
            </div>
            {suppressionScope === "matchers" ? (
              <div className="form-stack">
                <div className="section-heading">
                  <h4>Matchers</h4>
                  <button
                    className="ghost-button"
                    type="button"
                    onClick={() => matcherFields.append(emptySuppressionMatcher())}
                  >
                    Add matcher
                  </button>
                </div>
                {matcherFields.fields.map((field, index) => (
                  <div className="matcher-row" key={field.id}>
                    <FormField label="Matcher key" help="The alert label to match, such as alertname or cluster.">
                      <input {...form.register(`matchers.${index}.label_key` as const)} list="suppression-matcher-key-options" />
                      <FieldError message={form.formState.errors.matchers?.[index]?.label_key?.message} />
                    </FormField>
                    <FormField label="Operator" help="eq matches exact values; regex allows pattern matching. Multiple rows are combined with AND.">
                      <select {...form.register(`matchers.${index}.operator` as const)}>
                        <option value="eq">eq</option>
                        <option value="neq">neq</option>
                        <option value="regex">regex</option>
                        <option value="nregex">nregex</option>
                        <option value="exists">exists</option>
                        <option value="not_exists">not_exists</option>
                      </select>
                    </FormField>
                    <SuppressionMatcherValueField
                      form={form}
                      index={index}
                      matcherKey={form.watch(`matchers.${index}.label_key`)}
                      matcherOperator={form.watch(`matchers.${index}.operator`)}
                      recipeNames={recipeNameOptions}
                      recipesLoading={recipesQuery.isLoading}
                    />
                    <button className="danger-button" type="button" onClick={() => matcherFields.remove(index)}>
                      Remove
                    </button>
                  </div>
                ))}
                <datalist id="suppression-matcher-key-options">
                  <option value="alertname" />
                  <option value="recipe.name" />
                  <option value="cluster" />
                  <option value="namespace" />
                  <option value="instance" />
                  <option value="severity" />
                </datalist>
                <FieldError message={form.formState.errors.matchers?.message} />
              </div>
            ) : (
              <div className="helper-card">
                <strong>Global suppression scope</strong>
                <p>All alerts are suppressed for this window. Switch back to matcher scope to target specific alert labels.</p>
              </div>
            )}
            <div className="form-actions">
              <button className="primary-button" disabled={createMutation.isPending} type="submit">
                {createMutation.isPending ? "Creating..." : "Create suppression"}
              </button>
            </div>
          </fieldset>
        </form>
      </Panel>

      <Panel
        title="Suppression windows"
        subtitle="Review current coverage first, then scan expired and canceled windows below for audit context."
      >
        <div className="suppression-sections">
          <section className="suppression-section">
            <div className="section-heading compact">
              <div>
                <h4>Current and Upcoming</h4>
                <p>Active and scheduled suppressions that can still affect incoming alerts.</p>
              </div>
              <StatusBadge status="active">{currentSuppressions.length}</StatusBadge>
            </div>
            <div className="list-stack">
              {currentSuppressions.length ? (
                currentSuppressions.map((item) => (
                  <div
                    className={`suppression-card ${focusedId === String(item.id) ? "highlighted" : ""}`}
                    key={item.id}
                  >
                    <div className="suppression-card-main">
                      <div className="feed-title-row">
                        <strong>{item.name}</strong>
                        <StatusBadge status={item.status}>{item.status}</StatusBadge>
                      </div>
                      <p>{item.reason || "No reason provided."}</p>
                      <div className="suppression-meta-grid">
                        <span>{formatDate(item.starts_at)} to {formatSuppressionEndsAt(item.ends_at)}</span>
                        <span>
                          Source: {item.source_service_type || item.source}
                          {item.source_ref ? ` • Silence ${item.source_ref}` : ""}
                        </span>
                      </div>
                    </div>
                    <div className="suppression-card-actions">
                      <button
                        className="ghost-button"
                        disabled={!canEdit || cancelMutation.isPending || item.status === "canceled"}
                        type="button"
                        onClick={() => {
                          setPendingCancellation(item);
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ))
              ) : (
                <div className="empty-state">No active or scheduled suppressions.</div>
              )}
            </div>
          </section>

          <section className="suppression-section">
            <div className="section-heading compact">
              <div>
                <h4>Past Windows</h4>
                <p>Expired and canceled suppressions stay visible here for review and cleanup.</p>
              </div>
              <StatusBadge status="expired">{pastSuppressions.length}</StatusBadge>
            </div>
            <div className="list-stack">
              {pastSuppressions.length ? (
                pastSuppressions.map((item) => (
                  <div
                    className={`suppression-card suppression-card-past ${focusedId === String(item.id) ? "highlighted" : ""}`}
                    key={item.id}
                  >
                    <div className="suppression-card-main">
                      <div className="feed-title-row">
                        <strong>{item.name}</strong>
                        <StatusBadge status={item.status}>{item.status}</StatusBadge>
                      </div>
                      <p>{item.reason || "No reason provided."}</p>
                      <div className="suppression-meta-grid">
                        <span>{formatDate(item.starts_at)} to {formatSuppressionEndsAt(item.ends_at)}</span>
                        <span>
                          Source: {item.source_service_type || item.source}
                          {item.source_ref ? ` • Silence ${item.source_ref}` : ""}
                        </span>
                      </div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="empty-state">No expired or canceled suppressions yet.</div>
              )}
            </div>
          </section>
        </div>
      </Panel>
      {pendingCancellation ? (
        <ReviewChangesDialog
          changes={reviewChangeRows(
            {
              status: pendingCancellation.status,
              suppressed_until: formatLongDate(pendingCancellation.ends_at),
            },
            {
              status: "canceled",
              suppressed_until: "Ends now",
            },
            {
              status: "Status",
              suppressed_until: "Suppressed until",
            },
          )}
          confirmLabel="Cancel suppression"
          consequence="Canceling this suppression can let matching alerts resume normal routing and ticket activity immediately."
          impact="PoundCake queues an order to expire the silence in Alertmanager."
          immediateChanges={[
            "Future alert evaluations stop honoring this suppression window as soon as the cancellation is stored.",
            "Matching alerts can resume normal routing, ticket updates, and notification fan-out on their next evaluation cycle.",
          ]}
          isPending={cancelMutation.isPending}
          onCancel={() => setPendingCancellation(null)}
          onConfirm={() => cancelMutation.mutate({ id: pendingCancellation.id, name: pendingCancellation.name })}
          pendingLabel="Canceling..."
          requireText="cancel"
          summary={[
            { label: "Suppression", value: pendingCancellation.name },
            { label: "Status", value: pendingCancellation.status },
            { label: "Window end", value: formatLongDate(pendingCancellation.ends_at) },
          ]}
          title="Review suppression cancellation"
          verificationHint="Check the Suppressions page and any affected Orders after this cancellation if alerts may reopen."
          verifyChecks={[
            "Confirm this window now shows as canceled in Suppressions.",
            "Refresh affected Orders or communication activity if matching alerts are expected to reopen.",
          ]}
        />
      ) : null}
    </div>
  );
}

function SuppressionMatcherValueField({
  form,
  index,
  matcherKey,
  matcherOperator,
  recipeNames,
  recipesLoading,
}: {
  form: ReturnType<typeof useForm<z.infer<typeof suppressionSchema>>>;
  index: number;
  matcherKey?: string;
  matcherOperator?: string;
  recipeNames: string[];
  recipesLoading: boolean;
}) {
  const usesRecipeName = matcherKey === "recipe.name";
  const valueNotUsed = matcherOperator === "exists" || matcherOperator === "not_exists";
  const exactRecipeMatch = usesRecipeName && (matcherOperator === "eq" || matcherOperator === "neq");
  const fieldName = `matchers.${index}.value` as const;

  useEffect(() => {
    if (exactRecipeMatch && recipeNames.length === 1 && !form.getValues(fieldName)) {
      form.setValue(fieldName, recipeNames[0]);
    }
  }, [exactRecipeMatch, fieldName, form, recipeNames]);

  if (valueNotUsed) {
    return (
      <FormField label="Matcher value" help="Value is ignored for exists and not_exists operators.">
        <input disabled value="" />
      </FormField>
    );
  }

  if (exactRecipeMatch) {
    return (
      <FormField label="Matcher value" help="Choose the recipe name this suppression should target.">
        <select {...form.register(fieldName)} disabled={recipesLoading || !recipeNames.length}>
          <option value="">{recipesLoading ? "Loading recipes..." : "Choose a recipe"}</option>
          {recipeNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </FormField>
    );
  }

  if (usesRecipeName) {
    return (
      <FormField label="Matcher value" help="Use a recipe name or pattern. Known recipes are available as autocomplete suggestions.">
        <input {...form.register(fieldName)} list="suppression-recipe-name-options" />
        <datalist id="suppression-recipe-name-options">
          {recipeNames.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </FormField>
    );
  }

  return (
    <FormField label="Matcher value" help="Leave value blank for exists and not_exists operators.">
      <input {...form.register(fieldName)} />
    </FormField>
  );
}

function OperatorAuditPage() {
  const [surfaceFilter, setSurfaceFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const query = useQuery({
    queryKey: ["operator-audit", surfaceFilter, statusFilter],
    queryFn: () => {
      const params = new URLSearchParams();
      params.set("limit", "150");
      if (surfaceFilter) {
        params.set("surface", surfaceFilter);
      }
      if (statusFilter) {
        params.set("status", statusFilter);
      }
      return apiGet(
        `/api/v1/ui/operator-actions?${params.toString()}`,
        operatorAuditRecordArraySchema,
      );
    },
  });

  if (query.isLoading) {
    return <PageLoading message="Loading operator change history." />;
  }

  if (query.isError || !query.data) {
    return <PageError message={getErrorMessage(query.error)} />;
  }

  const rows = query.data;
  const surfaces = Array.from(new Set(rows.map((item) => item.surface))).sort();
  const statuses = Array.from(new Set(rows.map((item) => item.status))).sort();
  const selected = rows.find((item) => item.id === selectedId) || rows[0] || null;

  return (
    <div className="page-stack">
      <PageHeader
        title="Operator Audit"
        description="Reader-safe history of UI-initiated operator changes, including attempts, outcomes, and changed surfaces."
      />

      <div className="toolbar">
        <label>
          Surface
          <select value={surfaceFilter} onChange={(event) => setSurfaceFilter(event.target.value)}>
            <option value="">All</option>
            {surfaces.map((surface) => (
              <option key={surface} value={surface}>
                {titleize(surface.replace(/\./g, " "))}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="">All</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {titleize(status)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="master-detail">
        <Panel title="Audit events" subtitle={`${rows.length} event(s) in view.`}>
          <div className="list-stack incident-list">
            {rows.length ? (
              rows.map((item) => (
                <button
                  className={`incident-row ${selected?.id === item.id ? "active" : ""}`}
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                >
                  <div>
                    <strong>{titleize(item.action.replace(/_/g, " "))}</strong>
                    <p>
                      {titleize(item.surface.replace(/[._]/g, " "))} • {item.target || "No target"} •{" "}
                      {item.actor_username || "unknown actor"}
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={item.status}>{item.status}</StatusBadge>
                    <span>{formatDate(item.created_at)}</span>
                  </div>
                </button>
              ))
            ) : (
              <EmptyState message="No operator audit events match the current filters." />
            )}
          </div>
        </Panel>

        <Panel title="Selected event" subtitle="Target, actor, and redacted change details for one operator action.">
          {selected ? (
            <div className="detail-stack">
              <DetailList>
                <DetailRow label="Action" value={titleize(selected.action.replace(/_/g, " "))} />
                <DetailRow label="Surface" value={titleize(selected.surface.replace(/[._]/g, " "))} />
                <DetailRow label="Status" value={selected.status} />
                <DetailRow label="Target" value={selected.target || "-"} />
                <DetailRow label="Actor" value={selected.actor_username || "-"} />
                <DetailRow label="Role" value={selected.actor_role || "-"} />
                <DetailRow label="Request ID" value={selected.req_id || "-"} />
                <DetailRow label="Timestamp" value={formatLongDate(selected.created_at)} />
              </DetailList>
              <section className="detail-section">
                <h4>Details</h4>
                <pre className="json-block">{compactJson(selected.details)}</pre>
              </section>
            </div>
          ) : (
            <EmptyState message="Select an audit event to inspect it." />
          )}
        </Panel>
      </div>
    </div>
  );
}

function dishIngredientStatusDetails(ingredient: DishIngredientStatusRecord): Record<string, unknown> {
  const details: Record<string, unknown> = {
    role: ingredient.execution_role,
    operation: ingredient.operation,
    result: ingredient.result_status,
    message: ingredient.result_message,
    summary: ingredient.result_summary,
  };
  return Object.fromEntries(
    Object.entries(details).filter(([, value]) => {
      if (value === undefined || value === null || value === "") {
        return false;
      }
      if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) {
        return false;
      }
      return true;
    }),
  );
}

function hasDishIngredientStatusDetails(ingredient: DishIngredientStatusRecord): boolean {
  return Object.keys(dishIngredientStatusDetails(ingredient)).length > 0;
}

function ExecutionActivityPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState("");
  const [phaseFilter, setPhaseFilter] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const query = useQuery({
    queryKey: ["activity-dishes", "operator"],
    queryFn: () => apiGet("/api/v1/dishes/status?limit=100&order_scope=operator", dishStatusRecordArraySchema),
  });

  const selectedDishId = searchParams.get("dish");
  const activityRows = query.data || [];
  const rows = activityRows.filter((item) => {
    if (statusFilter && statusFilter !== (item.dish_exec_status || item.processing_status || "")) {
      return false;
    }
    if (phaseFilter && phaseFilter !== item.run_phase) {
      return false;
    }
    if (!deferredSearch) {
      return true;
    }
    const haystack = [
      item.recipe_name,
      item.dish_exec_status,
      item.run_phase,
      item.order_id ? `order ${item.order_id}` : "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(deferredSearch.toLowerCase());
  });

  const selected =
    (selectedDishId ? activityRows.find((item) => String(item.id) === selectedDishId) : undefined) || rows[0];
  const selectedIngredientsQuery = useQuery({
    queryKey: ["activity-dish-ingredients", selected?.id],
    enabled: Boolean(selected?.id),
    queryFn: () =>
      apiGet(
        `/api/v1/dishes/${selected?.id}/ingredient-status`,
        dishIngredientStatusRecordArraySchema,
      ),
  });
  const selectedIngredientRows = selectedIngredientsQuery.data || [];
  const selectedIngredientSummary = summarizeDishIngredients(selectedIngredientRows);
  const selectedStatus = selected ? displayDishStatus(selected, selectedIngredientSummary) : "";
  const selectedDuration = selected ? displayDishDuration(selected, selectedIngredientSummary) : "Pending";

  useEffect(() => {
    if (!selectedDishId && rows[0]) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set("dish", String(rows[0].id));
      setSearchParams(nextParams, { replace: true });
    }
  }, [rows, searchParams, selectedDishId, setSearchParams]);

  function selectDish(dishId: number) {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set("dish", String(dishId));
    setSearchParams(nextParams);
  }

  if (query.isLoading) {
    return <PageLoading message="Loading dish work execution activity." />;
  }

  if (query.isError || !query.data) {
    return <PageError message={getErrorMessage(query.error)} />;
  }

  return (
    <div className="page-stack">
      <PageHeader
        title="Work Execution Activity"
        description="Dish work execution history across orders, with quick links back to the originating order when one exists."
      />
      <div className="toolbar">
        <label>
          Phase
          <select value={phaseFilter} onChange={(event) => setPhaseFilter(event.target.value)}>
            <option value="">All</option>
            {Array.from(new Set(query.data.map((item) => item.run_phase))).sort().map((phase) => (
              <option key={phase} value={phase}>
                {titleize(phase)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="">All</option>
            {Array.from(new Set(query.data.map((item) => item.dish_exec_status || item.processing_status || "unknown"))).sort().map((status) => (
              <option key={status} value={status}>
                {titleize(status)}
              </option>
            ))}
          </select>
        </label>
        <label className="toolbar-search">
          Search
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Recipe, phase, status, order"
          />
        </label>
      </div>

      <div className="master-detail">
        <Panel title="Dish Work Executions" subtitle={`${rows.length} activity records in view.`}>
          <div className="list-stack incident-list">
            {rows.length ? (
              rows.map((item) => (
                <button
                  className={`incident-row ${selected?.id === item.id ? "active" : ""}`}
                  key={item.id}
                  type="button"
                  onClick={() => selectDish(item.id)}
                >
                  <div>
                    <strong>{item.recipe_name || `Recipe #${item.recipe_id}`}</strong>
                    <p>
                      {titleize(item.run_phase)} • {item.dish_exec_status || item.processing_status || "Work execution pending"} •{" "}
                      {item.order_id ? `Order #${item.order_id}` : "No order linked"}
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={displayDishStatus(item)}>
                      {displayDishStatus(item)}
                    </StatusBadge>
                    <span>{formatDate(item.updated_at)}</span>
                  </div>
                </button>
              ))
            ) : (
              <EmptyState message="No dish executions match the current filters." />
            )}
          </div>
        </Panel>

        <Panel title="Work Execution Drilldown" subtitle="Dish details, order linkage, and the latest work execution outcome.">
          {selected ? (
            <div className="detail-stack">
              <section className="detail-hero">
                <div>
                  <div className="eyebrow">Dish #{selected.id}</div>
                  <h3>{selected.recipe_name || `Recipe #${selected.recipe_id}`}</h3>
                  <p>
                    {titleize(selected.run_phase)} phase • updated{" "}
                    {formatLongDate(selected.updated_at)}
                  </p>
                </div>
                <div className="drilldown-status-list">
                  <StatusListItem label="Processing" value={selected.processing_status} />
                  <StatusListItem label="Work execution" value={selectedStatus} />
                  <StatusListItem label="Work time" value={selectedDuration} />
                  <StatusListItem label="Order" value={selected.order_id ? `#${selected.order_id}` : "Unlinked"} />
                </div>
              </section>

              <div className="form-actions">
                {selected.order_id ? (
                  <Link className="primary-button" to={`/incidents/${selected.order_id}?dish=${selected.id}`}>
                    Open order drilldown
                  </Link>
                ) : null}
              </div>

              <div className="kv-grid">
                <KeyValue label="Recipe" value={selected.recipe_name || `Recipe #${selected.recipe_id}`} />
                <KeyValue label="Order" value={selected.order_id ? `Order #${selected.order_id}` : "-"} />
                <KeyValue label="Phase" value={titleize(selected.run_phase)} />
                <KeyValue label="Processing status" value={selected.processing_status} />
                <KeyValue label="Work execution status" value={selectedStatus || "-"} />
                <KeyValue label="Expected work time" value={selected.expected_run_secs ? `${selected.expected_run_secs}s` : "-"} />
                <KeyValue label="Work execution time" value={selectedDuration} />
                <KeyValue label="Wall time" value={displayDishWallTime(selected)} />
                <KeyValue label="Started" value={formatLongDate(selected.started_at)} />
                <KeyValue label="Completed" value={formatLongDate(selected.completed_at)} />
                <KeyValue label="Created" value={formatLongDate(selected.created_at)} />
                <KeyValue label="Updated" value={formatLongDate(selected.updated_at)} />
              </div>

              {selectedIngredientsQuery.isLoading ? (
                <div className="helper-card">
                  <strong>Loading dish-step outcomes</strong>
                  <p>Fetching dish-step work execution details for this dish.</p>
                </div>
              ) : (
                <div className="helper-card">
                  <strong>Sanitized execution status</strong>
                  <p>
                    Reader-safe dish-step status includes phase, operation, result, and adapter-provided summaries after control-plane sanitization.
                  </p>
                </div>
              )}
              {selectedIngredientRows.length ? (
                <section>
                  <div className="section-heading">
                    <h4>Dish Steps</h4>
                    <p>
                      Step-level work execution state and sanitized evidence reported by Cook, Expediter, and adapter reconciliation.
                    </p>
                  </div>
                  {selected.work_execution_groups?.length ? (
                    <div className="compact-metric-row">
                      {selected.work_execution_groups.map((group) => (
                        <MetricPill
                          key={`${group.depth}-${group.parallel_group}`}
                          label={`Depth ${group.depth} / group ${group.parallel_group}`}
                          value={`${group.total_seconds}s across ${group.rows}`}
                        />
                      ))}
                    </div>
                  ) : null}
                  <div className="list-stack">
                    {selectedIngredientRows.map((ingredient) => (
                      <div
                        className="feed-row"
                        key={ingredient.id}
                      >
                        <div className="execution-history-head">
                          <div>
                            <strong>
                              {ingredient.execution_role ? `${titleize(ingredient.execution_role)}: ` : ""}
                              {ingredient.task_key || `${ingredient.service_type}:${ingredient.service_exec}`}
                            </strong>
                            <p>
                              {ingredient.service_type || "unknown"} • {ingredient.service_exec || "unknown"} • attempt{" "}
                              {ingredient.attempt}
                            </p>
                          </div>
                          <div className="feed-meta">
                            <StatusBadge status={ingredient.service_exec_status}>{ingredient.service_exec_status}</StatusBadge>
                            <span>{ingredient.service_exec_run_time === null || ingredient.service_exec_run_time === undefined ? "Pending" : `${ingredient.service_exec_run_time}s`}</span>
                          </div>
                        </div>
                        {hasDishIngredientStatusDetails(ingredient) ? (
                          <pre className="json-block">
                            {compactJson(dishIngredientStatusDetails(ingredient))}
                          </pre>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          ) : (
            <EmptyState message="Select a dish execution to inspect its details." />
          )}
        </Panel>
      </div>
    </div>
  );
}

function SystemActivityPage() {
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const query = useQuery({
    queryKey: ["system-activity"],
    queryFn: async () => {
      const [tasks, orders, dishes] = await Promise.all([
        apiGet("/api/v1/scheduled-tasks/status", scheduledTaskStatusRecordArraySchema),
        apiGet("/api/v1/orders/status?limit=100&order_scope=system", orderStatusRecordArraySchema),
        apiGet("/api/v1/dishes/status?limit=100&order_scope=system", dishStatusRecordArraySchema),
      ]);
      return { tasks, orders, dishes };
    },
  });

  if (query.isLoading) {
    return <PageLoading message="Loading system activity." />;
  }

  if (query.isError || !query.data) {
    return <PageError message={getErrorMessage(query.error)} />;
  }

  const { tasks, orders, dishes } = query.data;
  const normalizedSearch = deferredSearch.trim().toLowerCase();
  const visibleOrders = orders.filter((order) => {
    if (!normalizedSearch) return true;
    return [
      order.alert_group_name,
      order.req_id,
      order.order_type,
      order.processing_status,
    ]
      .join(" ")
      .toLowerCase()
      .includes(normalizedSearch);
  });
  const visibleDishes = dishes.filter((dish) => {
    if (!normalizedSearch) return true;
    return [
      dish.recipe_name,
      dish.order_type,
      dish.processing_status,
      dish.dish_exec_status,
      dish.order_id ? `order ${dish.order_id}` : "",
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(normalizedSearch);
  });
  const visibleTasks = tasks.filter((task) => {
    if (!normalizedSearch) return true;
    return [
      task.task_key,
      task.task_type,
      task.service_type,
      task.service_exec,
      task.status,
      task.last_status,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase()
      .includes(normalizedSearch);
  });

  return (
    <div className="page-stack">
      <PageHeader
        title="System Activity"
        description="Scheduled work, plugin jobs, direct recipe runs, and their execution history."
      />
      <div className="toolbar">
        <label className="toolbar-search">
          Search
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Task, plugin, recipe, request id"
          />
        </label>
      </div>

      <div className="dashboard-grid">
        <MetricCard title="Scheduled Tasks" value={String(visibleTasks.length)} tone="neutral" />
        <MetricCard title="System Orders" value={String(visibleOrders.length)} tone="neutral" />
        <MetricCard title="System Executions" value={String(visibleDishes.length)} tone="neutral" />
      </div>

      <div className="content-grid two-column">
        <Panel title="Scheduled Tasks" subtitle={`${visibleTasks.length} task definitions in view.`}>
          <div className="list-stack">
            {visibleTasks.length ? (
              visibleTasks.map((task) => (
                <div className="feed-row" key={task.id}>
                  <div>
                    <strong>{task.task_key}</strong>
                    <p>
                      {titleize(task.task_type)} • {task.service_type || "core"} • every{" "}
                      {task.run_interval_seconds}s
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={task.status}>{task.status}</StatusBadge>
                    <span>{task.next_run_at ? formatDate(task.next_run_at) : "Not scheduled"}</span>
                  </div>
                </div>
              ))
            ) : (
              <EmptyState message="No scheduled tasks match the current search." />
            )}
          </div>
        </Panel>

        <Panel title="System Orders" subtitle={`${visibleOrders.length} internal orders in view.`}>
          <div className="list-stack">
            {visibleOrders.length ? (
              visibleOrders.map((order) => (
                <div className="feed-row" key={order.id}>
                  <div>
                    <strong>{order.alert_group_name}</strong>
                    <p>
                      {titleize(order.order_type)} • request {order.req_id}
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={order.processing_status}>{order.processing_status}</StatusBadge>
                    <Link className="ghost-button" to={`/incidents/${order.id}`}>
                      Open order
                    </Link>
                  </div>
                </div>
              ))
            ) : (
              <EmptyState message="No system orders match the current search." />
            )}
          </div>
        </Panel>
      </div>

      <Panel title="System Work Executions" subtitle={`${visibleDishes.length} execution records in view.`}>
        <div className="list-stack">
          {visibleDishes.length ? (
            visibleDishes.map((dish) => (
              <div className="feed-row" key={dish.id}>
                <div>
                  <strong>{dish.recipe_name || `Recipe #${dish.recipe_id}`}</strong>
                  <p>
                    {titleize(dish.run_phase)} • {dish.order_id ? `Order #${dish.order_id}` : "No order linked"} •{" "}
                    {titleize(dish.order_type)}
                  </p>
                </div>
                <div className="feed-meta">
                  <StatusBadge status={displayDishStatus(dish)}>
                    {displayDishStatus(dish)}
                  </StatusBadge>
                  <Link
                    className="ghost-button"
                    to={dish.order_id ? `/incidents/${dish.order_id}?dish=${dish.id}` : `/execution-activity?dish=${dish.id}`}
                  >
                    Open execution
                  </Link>
                </div>
              </div>
            ))
          ) : (
            <EmptyState message="No system executions match the current search." />
          )}
        </div>
      </Panel>
    </div>
  );
}

function AlertRulesPage() {
  const settings = useSettings();
  const principal = usePrincipal();
  const notify = useToast();
  const queryClient = useQueryClient();
  const servicePlugins = useServicePlugins();
  const k8sPlugin = servicePlugins.find((plugin) => plugin.service_type === "k8s");
  const [namespace, setNamespace] = useState(settings.prometheus_crd_namespace || "monitoring");
  const [search, setSearch] = useState("");
  const [selectedName, setSelectedName] = useState("");
  const [selectedRuleKey, setSelectedRuleKey] = useState("");
  const [ruleEditorText, setRuleEditorText] = useState("{}");
  const [pendingRuleSave, setPendingRuleSave] = useState<{
    crdName: string;
    groupName: string;
    ruleName: string;
    currentRuleData: Record<string, unknown>;
    ruleData: Record<string, unknown>;
  } | null>(null);
  const canEdit = canManageWorkflows(principal);

  const query = useQuery({
    queryKey: ["prometheus-rules", namespace],
    queryFn: () =>
      apiGet(
        `/api/v1/plugins/k8s/prometheus-rules?namespace=${encodeURIComponent(namespace)}`,
        prometheusRuleListResponseSchema,
      ),
    enabled: Boolean(k8sPlugin && namespace.trim()),
  });

  const saveRuleMutation = useMutation({
    mutationFn: async (payload: {
      crdName: string;
      groupName: string;
      ruleName: string;
      ruleData: Record<string, unknown>;
    }) => {
      logOperatorAction({
        surface: "configuration.alerts",
        action: "save_live_rule",
        status: "attempt",
        target: `${payload.crdName}/${payload.ruleName}`,
        details: {
          group_name: payload.groupName,
          namespace,
        },
      });
      return apiPut(
        `/api/v1/plugins/k8s/prometheus-rules/${encodeURIComponent(payload.crdName)}/rules/${encodeURIComponent(payload.ruleName)}?namespace=${encodeURIComponent(namespace)}`,
        operatorActionAcceptedResponseSchema,
        {
          group_name: payload.groupName,
          rule_data: payload.ruleData,
        },
      );
    },
    onSuccess: async (result, payload) => {
      logOperatorAction({
        surface: "configuration.alerts",
        action: "save_live_rule",
        status: "success",
        target: `${payload.crdName}/${payload.ruleName}`,
        details: {
          group_name: payload.groupName,
          namespace,
          order_id: result.order_id,
        },
      });
      notify("success", `Update order ${result.order_id} accepted for ${payload.ruleName}.`);
      setPendingRuleSave(null);
      await queryClient.invalidateQueries({ queryKey: ["prometheus-rules", namespace] });
    },
    onError: (error, payload) => {
      logOperatorAction({
        surface: "configuration.alerts",
        action: "save_live_rule",
        status: "failure",
        target: payload ? `${payload.crdName}/${payload.ruleName}` : undefined,
        details: {
          group_name: payload?.groupName || null,
          namespace,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const exportRuleMutation = useMutation({
    mutationFn: async (payload: {
      crdName: string;
      groupName: string;
      ruleName: string;
    }) =>
      apiPost("/api/v1/plugins/genestack_monitoring/export-alert-updates", operatorActionAcceptedResponseSchema, {
        namespace,
        crd_name: payload.crdName,
        group_name: payload.groupName,
        rule_name: payload.ruleName,
      }),
    onSuccess: (result) => notify("success", `Export order ${result.order_id} accepted. ${result.message}`),
    onError: (error) => notify("error", getErrorMessage(error)),
  });
  const deleteRuleMutation = useMutation({
    mutationFn: async (payload: { crdName: string; groupName: string; ruleName: string }) =>
      apiDelete(
        `/api/v1/plugins/k8s/prometheus-rules/${encodeURIComponent(payload.crdName)}/rules/${encodeURIComponent(payload.ruleName)}?namespace=${encodeURIComponent(namespace)}&group_name=${encodeURIComponent(payload.groupName)}`,
        operatorActionAcceptedResponseSchema,
      ),
    onSuccess: async (result, payload) => {
      notify("success", `Delete order ${result.order_id} accepted for ${payload.ruleName}.`);
      setPendingRuleSave(null);
      await queryClient.invalidateQueries({ queryKey: ["prometheus-rules", namespace] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });
  const catalogPluginEnabled = servicePlugins.some((plugin) => plugin.service_type === "genestack_monitoring" && plugin.enabled);
  const catalogTaskQuery = useQuery({
    queryKey: ["scheduled-tasks", "genestack_monitoring"],
    enabled: canEdit && catalogPluginEnabled,
    queryFn: () =>
      apiGet(
        "/api/v1/scheduled-tasks/status?service_type=genestack_monitoring",
        scheduledTaskStatusRecordArraySchema,
      ),
  });
  const catalogTask = catalogPluginEnabled ? catalogTaskQuery.data?.find(
    (task) => task.task_key === "plugin-content-sync:genestack_monitoring" && isOperatorRunnableScheduledTask(task),
  ) : undefined;
  const syncContentMutation = useMutation({
    mutationFn: (task: ScheduledTaskStatusRecord) =>
      apiPost(`/api/v1/scheduled-tasks/${task.id}/run-now`, scheduledTaskStatusRecordSchema),
    onSuccess: async (task) => {
      notify("success", task.last_message || "Catalog sync requested.");
      await queryClient.invalidateQueries({ queryKey: ["scheduled-tasks"] });
      await queryClient.invalidateQueries({ queryKey: ["system-activity"] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });
  const reloadPrometheusMutation = useMutation({
    mutationFn: () =>
      apiPost("/api/v1/plugins/prometheus/reload", operatorActionAcceptedResponseSchema, {}),
    onSuccess: (result) => notify("success", `Prometheus reload order ${result.order_id} accepted. ${result.message}`),
    onError: (error) => notify("error", getErrorMessage(error)),
  });

  const response = query.data;
  const rows = (response?.items || []).filter((item) => {
    const haystack = [
      item.name,
      item.namespace,
      ...item.groups.map((group) => group.name),
      ...item.groups.flatMap((group) => group.alert_names),
      ...item.groups.flatMap((group) => group.recording_names),
    ].join(" ").toLowerCase();
    return haystack.includes(search.trim().toLowerCase());
  });
  const selected = rows.find((item) => item.name === selectedName) || rows[0] || response?.items[0];
  const availableRules = selected ? extractPrometheusRules(selected) : [];
  const selectedRule =
    availableRules.find((rule) => rule.key === selectedRuleKey) || availableRules[0] || null;

  useEffect(() => {
    if (!selected) {
      setSelectedRuleKey("");
      return;
    }
    if (!availableRules.some((rule) => rule.key === selectedRuleKey)) {
      setSelectedRuleKey(availableRules[0]?.key || "");
    }
  }, [selected, availableRules, selectedRuleKey]);

  useEffect(() => {
    if (!selectedRule) {
      setRuleEditorText("{}");
      return;
    }
    setRuleEditorText(compactJson(selectedRule.rule_data));
  }, [selectedRule?.key]);

  async function handleSaveRule() {
    if (!selected || !selectedRule) {
      return;
    }
    const parsed = parseOptionalJson(ruleEditorText, `${selectedRule.rule_name} JSON`);
    if (!parsed) {
      notify("error", "Rule JSON is required.");
      return;
    }
    setPendingRuleSave({
      crdName: selected.name,
      groupName: selectedRule.group_name,
      ruleName: selectedRule.rule_name,
      currentRuleData: selectedRule.rule_data,
      ruleData: parsed,
    });
  }

  async function handleExportRule() {
    if (!selected || !selectedRule) {
      return;
    }
    await exportRuleMutation.mutateAsync({
      crdName: selected.name,
      groupName: selectedRule.group_name,
      ruleName: selectedRule.rule_name,
    });
  }

  if (!k8sPlugin) {
    return <PageError message="The Kubernetes service plugin is not registered." />;
  }

  return (
    <div className="page-stack">
      <PageHeader
        title="Alert Rules"
        description="Edit live PrometheusRule entries through the k8s plugin, then export Genestack-managed updates through a separate PR flow."
      />

      <Panel
        title="Git catalog"
        subtitle="Sync the Genestack monitoring catalog into PoundCake, or export one live rule as a reviewable pull request."
      >
        <div className="form-actions">
          <button
            className="ghost-button"
            disabled={!canEdit || syncContentMutation.isPending || !catalogTask}
            type="button"
            onClick={() => catalogTask && syncContentMutation.mutate(catalogTask)}
          >
            {syncContentMutation.isPending ? "Requesting..." : "Sync catalog"}
          </button>
          <p className="login-note">
            Export on a selected rule opens a GitHub PR. Leave that PR unmerged unless the rule change should land in genestack-monitoring.
          </p>
        </div>
      </Panel>

      <div className="toolbar">
        <label>
          Namespace
          <input value={namespace} onChange={(event) => setNamespace(event.target.value)} />
        </label>
        <label className="toolbar-search">
          Search
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Rule, group, alert, record"
          />
        </label>
        <button type="button" onClick={() => query.refetch()} disabled={query.isFetching}>
          {query.isFetching ? "Refreshing..." : "Refresh"}
        </button>
        <button
          type="button"
          disabled={
            !canEdit ||
            reloadPrometheusMutation.isPending ||
            !servicePlugins.some((plugin) => plugin.service_type === "prometheus")
          }
          onClick={() => reloadPrometheusMutation.mutate()}
        >
          {reloadPrometheusMutation.isPending ? "Reloading..." : "Reload Prometheus"}
        </button>
      </div>

      {query.isError ? <PageError message={getErrorMessage(query.error)} /> : null}

      <div className="metric-grid">
        <MetricCard title="Resources" value={String(response?.resource_count || 0)} tone={k8sPlugin.health_status}>
          PrometheusRule CRDs
        </MetricCard>
        <MetricCard title="Groups" value={String(response?.group_count || 0)} tone="healthy">
          Rule groups
        </MetricCard>
        <MetricCard title="Alerts" value={String(response?.alert_count || 0)} tone="healthy">
          Alerting rules
        </MetricCard>
        <MetricCard title="Records" value={String(response?.recording_count || 0)} tone="unknown">
          Recording rules
        </MetricCard>
      </div>

      <div className="master-detail">
        <Panel
          title="PrometheusRule resources"
          subtitle={response ? `${rows.length} of ${response.resource_count} resource(s) in ${response.namespace}.` : "Loading resources."}
        >
          {query.isLoading ? (
            <PageLoading message="Loading PrometheusRule resources." />
          ) : rows.length ? (
            <div className="list-stack incident-list">
              {rows.map((item) => (
                <button
                  className={`incident-row ${selected?.name === item.name ? "active" : ""}`}
                  key={`${item.namespace}/${item.name}`}
                  type="button"
                  onClick={() => setSelectedName(item.name)}
                >
                  <div>
                    <strong>{item.name}</strong>
                    <p>
                      {item.namespace} • {item.group_count} group(s) • {item.rule_count} rule(s)
                    </p>
                  </div>
                  <div className="feed-meta">
                    <StatusBadge status={item.alert_count ? "healthy" : "unknown"}>{item.alert_count} alerts</StatusBadge>
                    <span>{item.recording_count} records</span>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <EmptyState message="No PrometheusRule resources match the current namespace and search." />
          )}
        </Panel>

        <Panel title="Resource detail" subtitle="Inspect one CRD, edit one live rule, and export Genestack-managed changes separately.">
          {selected ? (
            <PrometheusRuleDetail
              item={selected}
              canEdit={canEdit}
              isDeleting={deleteRuleMutation.isPending}
              isExporting={exportRuleMutation.isPending}
              isSaving={saveRuleMutation.isPending}
              onDelete={() => {
                if (!selectedRule) {
                  return;
                }
                void deleteRuleMutation.mutateAsync({
                  crdName: selected.name,
                  groupName: selectedRule.group_name,
                  ruleName: selectedRule.rule_name,
                });
              }}
              onEditorChange={setRuleEditorText}
              onExport={handleExportRule}
              onRuleSelect={setSelectedRuleKey}
              onSave={handleSaveRule}
              ruleEditorText={ruleEditorText}
              selectedRule={selectedRule}
            />
          ) : (
            <EmptyState message="Select a PrometheusRule resource." />
          )}
        </Panel>
      </div>
      {pendingRuleSave ? (
        <ReviewChangesDialog
          changes={reviewChangeRows(
            {
              rule_definition: pendingRuleSave.currentRuleData,
            },
            {
              rule_definition: pendingRuleSave.ruleData,
            },
            {
              rule_definition: "Rule definition",
            },
          )}
          confirmLabel="Queue rule update"
          consequence="The update order changes the live PrometheusRule in the cluster. Alert evaluation can change before any Git export happens."
          impact="Prometheus uses the updated definition after the cluster applies it."
          immediateChanges={[
            "Prometheus starts using the saved live rule definition on the next evaluation cycle.",
            "Cluster behavior can change before a Git export runs.",
          ]}
          isPending={saveRuleMutation.isPending}
          onCancel={() => setPendingRuleSave(null)}
          onConfirm={() => void saveRuleMutation.mutateAsync(pendingRuleSave)}
          pendingLabel="Saving..."
          requireText="save"
          summary={[
            { label: "Namespace", value: namespace },
            { label: "Resource", value: pendingRuleSave.crdName },
            { label: "Rule", value: pendingRuleSave.ruleName },
            { label: "Group", value: pendingRuleSave.groupName },
          ]}
          title="Review live alert rule save"
          verificationHint="Refresh Alerts after saving and verify any active Orders if this rule is already firing."
          verifyChecks={[
            "Refresh the selected PrometheusRule resource to confirm the live definition matches the intended JSON.",
            "Check active Alerts and any related Orders if this rule can change firing behavior right away.",
          ]}
        />
      ) : null}
    </div>
  );
}

function PrometheusRuleDetail({
  item,
  selectedRule,
  ruleEditorText,
  onRuleSelect,
  onEditorChange,
  onSave,
  onExport,
  onDelete,
  isSaving,
  isExporting,
  isDeleting,
  canEdit,
}: {
  item: PrometheusRuleResourceRecord;
  selectedRule: AlertRuleEditorRecord | null;
  ruleEditorText: string;
  onRuleSelect: (value: string) => void;
  onEditorChange: (value: string) => void;
  onSave: () => void;
  onExport: () => void;
  onDelete: () => void;
  isSaving: boolean;
  isExporting: boolean;
  isDeleting: boolean;
  canEdit: boolean;
}) {
  const rules = extractPrometheusRules(item);
  return (
    <div className="detail-stack">
      <section className="detail-hero">
        <div>
          <div className="eyebrow">{item.namespace}</div>
          <h3>{item.name}</h3>
          <p>
            {item.group_count} group(s) • {item.rule_count} rule(s)
          </p>
        </div>
        <div className="hero-strip">
          <MetricPill label="Alerts" value={String(item.alert_count)} />
          <MetricPill label="Records" value={String(item.recording_count)} />
          <MetricPill label="Labels" value={String(Object.keys(item.labels || {}).length)} />
        </div>
      </section>

      <section className="detail-section">
        <h4>Rule groups</h4>
        <div className="list-stack">
          {item.groups.length ? (
            item.groups.map((group) => (
              <div className="preview-card" key={group.name}>
                <div className="feed-row">
                  <div>
                    <strong>{group.name}</strong>
                    <p>
                      {group.rule_count} rule(s) • {group.alert_count} alert(s) • {group.recording_count} record(s)
                    </p>
                  </div>
                </div>
                <div className="chip-list">
                  {[...group.alert_names, ...group.recording_names].slice(0, 24).map((name) => (
                    <span className="mini-chip" key={`${group.name}-${name}`}>{name}</span>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <EmptyState message="This resource does not contain rule groups." />
          )}
        </div>
      </section>

      <section className="detail-section">
        <h4>Rules</h4>
        <div className="list-stack">
          {rules.length ? (
            rules.map((rule) => (
              <button
                className={`incident-row ${selectedRule?.key === rule.key ? "active" : ""}`}
                key={rule.key}
                type="button"
                onClick={() => onRuleSelect(rule.key)}
              >
                <div>
                  <strong>{rule.rule_name}</strong>
                  <p>
                    {rule.group_name} • {rule.rule_kind}
                  </p>
                </div>
                <div className="feed-meta">
                  <span>{rule.source ? "Genestack-mapped" : "Live only"}</span>
                </div>
              </button>
            ))
          ) : (
            <EmptyState message="This resource does not contain editable rules." />
          )}
        </div>
      </section>

      <section className="detail-section">
        <h4>Live rule editor</h4>
        {selectedRule ? (
          <PrometheusRuleForm
            canEdit={canEdit}
            isDeleting={isDeleting}
            isExporting={isExporting}
            isSaving={isSaving}
            onDelete={onDelete}
            onEditorChange={onEditorChange}
            onExport={onExport}
            onSave={onSave}
            ruleEditorText={ruleEditorText}
            selectedRule={selectedRule}
          />
        ) : (
          <EmptyState message="Select one rule to edit." />
        )}
      </section>

      <section className="detail-section">
        <h4>Labels</h4>
        <pre className="json-block">{compactJson(item.labels)}</pre>
      </section>

      <section className="detail-section">
        <h4>Raw CRD</h4>
        <pre className="json-block">{compactJson(item.raw)}</pre>
      </section>
    </div>
  );
}

function PrometheusRuleForm({
  selectedRule,
  ruleEditorText,
  onEditorChange,
  onSave,
  onExport,
  onDelete,
  isSaving,
  isExporting,
  isDeleting,
  canEdit,
}: {
  selectedRule: AlertRuleEditorRecord;
  ruleEditorText: string;
  onEditorChange: (value: string) => void;
  onSave: () => void;
  onExport: () => void;
  onDelete: () => void;
  isSaving: boolean;
  isExporting: boolean;
  isDeleting: boolean;
  canEdit: boolean;
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  let parsed: Record<string, unknown> = selectedRule.rule_data;
  try {
    const candidate = JSON.parse(ruleEditorText);
    if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
      parsed = candidate as Record<string, unknown>;
    }
  } catch {
    parsed = selectedRule.rule_data;
  }
  const expr = String(parsed.expr || "");
  const duration = String(parsed.for || parsed.duration || "");
  const labelsText = compactJson(parsed.labels || {});
  const annotationsText = compactJson(parsed.annotations || {});

  function patchRule(patch: Record<string, unknown>) {
    onEditorChange(compactJson({ ...parsed, ...patch }));
  }

  return (
    <div className="form-stack">
      <div className="helper-card">
        <strong>{selectedRule.rule_name}</strong>
        <p>
          {selectedRule.group_name} • {selectedRule.rule_kind} • {String(selectedRule.source?.file || "no source annotation")}
        </p>
      </div>
      <FormField label="Expression" help="PromQL expression that drives the alert condition.">
        <textarea
          disabled={!canEdit || isSaving}
          rows={5}
          value={expr}
          onChange={(event) => patchRule({ expr: event.target.value })}
        />
      </FormField>
      <FormField label="For duration" help="How long the expression must be true before the alert fires.">
        <input
          disabled={!canEdit || isSaving}
          value={duration}
          onChange={(event) => patchRule({ for: event.target.value })}
          placeholder="5m"
        />
      </FormField>
      <FormField label="Labels (JSON)" help="Use labels for routing, grouping, and severity.">
        <textarea
          disabled={!canEdit || isSaving}
          rows={4}
          value={labelsText}
          onChange={(event) => {
            try {
              const labels = JSON.parse(event.target.value);
              if (labels && typeof labels === "object" && !Array.isArray(labels)) {
                patchRule({ labels });
              }
            } catch {
              return;
            }
          }}
        />
      </FormField>
      <FormField label="Annotations (JSON)" help="Annotations become the operator-facing description and runbook context.">
        <textarea
          disabled={!canEdit || isSaving}
          rows={4}
          value={annotationsText}
          onChange={(event) => {
            try {
              const annotations = JSON.parse(event.target.value);
              if (annotations && typeof annotations === "object" && !Array.isArray(annotations)) {
                patchRule({ annotations });
              }
            } catch {
              return;
            }
          }}
        />
      </FormField>
      <button className="ghost-button" type="button" onClick={() => setShowAdvanced((current) => !current)}>
        {showAdvanced ? "Hide advanced JSON" : "Show advanced JSON"}
      </button>
      {showAdvanced ? (
        <textarea
          disabled={!canEdit || isSaving}
          rows={14}
          value={ruleEditorText}
          onChange={(event) => onEditorChange(event.target.value)}
        />
      ) : null}
      <div className="form-actions">
        <button type="button" disabled={!canEdit || isSaving} onClick={onSave}>
          {isSaving ? "Saving..." : "Save live rule"}
        </button>
        <button type="button" className="ghost-button" disabled={!canEdit || isExporting || !selectedRule.source} onClick={onExport}>
          {isExporting ? "Exporting..." : "Export to Genestack"}
        </button>
        <button type="button" className="danger-button" disabled={!canEdit || isDeleting} onClick={onDelete}>
          {isDeleting ? "Deleting..." : "Delete live rule"}
        </button>
      </div>
      {!selectedRule.source ? (
        <div className="login-note">
          Export is available only for rules with Genestack source annotations.
        </div>
      ) : null}
    </div>
  );
}

function extractPrometheusRules(item: PrometheusRuleResourceRecord): AlertRuleEditorRecord[] {
  const rawSpec = item.raw?.spec;
  const rawGroups =
    rawSpec && typeof rawSpec === "object" && "groups" in rawSpec && Array.isArray(rawSpec.groups)
      ? rawSpec.groups
      : [];
  const annotationPayload =
    typeof item.annotations?.["poundcake.io/alert-rule-sources"] === "string"
      ? item.annotations["poundcake.io/alert-rule-sources"]
      : "";
  let sourceMap: Record<string, Record<string, unknown>> = {};
  if (annotationPayload) {
    try {
      const parsed = JSON.parse(annotationPayload);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        sourceMap = parsed as Record<string, Record<string, unknown>>;
      }
    } catch {
      sourceMap = {};
    }
  }

  const rules: AlertRuleEditorRecord[] = [];
  rawGroups.forEach((group: unknown) => {
    if (!group || typeof group !== "object" || Array.isArray(group)) {
      return;
    }
    const groupName = String((group as { name?: unknown }).name || "");
    const rawRules = Array.isArray((group as { rules?: unknown[] }).rules)
      ? (group as { rules: unknown[] }).rules
      : [];
    rawRules.forEach((rawRule) => {
      if (!rawRule || typeof rawRule !== "object" || Array.isArray(rawRule)) {
        return;
      }
      const record = rawRule as Record<string, unknown>;
      const ruleName = String(record.alert || record.record || "");
      if (!ruleName) {
        return;
      }
      rules.push({
        service_type: "k8s",
        namespace: item.namespace,
        crd_name: item.name,
        group_name: groupName,
        rule_name: ruleName,
        rule_kind: record.record ? "record" : "alert",
        source: sourceMap[ruleName] || null,
        rule_data: record,
        checked_at: "",
        key: `${groupName}:${ruleName}`,
      });
    });
  });
  return rules;
}

function CommunicationPolicyPage() {
  const notify = useToast();
  const principal = usePrincipal();
  const queryClient = useQueryClient();
  const [pendingPolicyValues, setPendingPolicyValues] = useState<z.infer<typeof communicationsPolicySchema> | null>(null);
  const canEdit = canManageGlobalCommunications(principal);

  const policyQuery = useQuery({
    queryKey: ["communications-policy"],
    queryFn: () => apiGet("/api/v1/communications/policy", communicationPolicyRecordSchema),
  });

  const form = useForm<z.input<typeof communicationsPolicySchema>, unknown, z.output<typeof communicationsPolicySchema>>({
    resolver: zodResolver(communicationsPolicySchema),
    defaultValues: {
      routes: [],
    },
  });

  const routes = useFieldArray({
    control: form.control,
    name: "routes",
  });

  useEffect(() => {
    if (!policyQuery.data) {
      return;
    }
    form.reset({
      routes: policyQuery.data.routes.map((route) => ({
        id: route.id,
        label: route.label,
        execution_target: route.execution_target,
        destination_target: route.destination_target || "",
        provider_config: normalizeProviderConfigForForm(route.execution_target, route.provider_config),
        enabled: route.enabled,
        position: route.position,
      })),
    });
  }, [form, policyQuery.data]);

  const saveMutation = useMutation({
    mutationFn: async (values: z.infer<typeof communicationsPolicySchema>) => {
      const actionDetails = {
        route_count: values.routes.length,
        enabled_route_count: values.routes.filter((route) => route.enabled).length,
        service_types: Array.from(new Set(values.routes.map((route) => route.execution_target))).sort(),
      };
      logOperatorAction({
        surface: "configuration.global_communications",
        action: "save_global_policy",
        status: "attempt",
        details: actionDetails,
      });
      const request = communicationPolicyUpdateRequestSchema.parse({
        routes: values.routes.map((route, index) => ({
          id: route.id || undefined,
          label: route.label,
          execution_target: route.execution_target,
          destination_target: route.destination_target || "",
          provider_config: route.provider_config || {},
          enabled: route.enabled,
          position: index + 1,
        })),
      });
      return apiPut("/api/v1/communications/policy", communicationPolicyRecordSchema, request);
    },
    onSuccess: async (policy, values) => {
      logOperatorAction({
        surface: "configuration.global_communications",
        action: "save_global_policy",
        status: "success",
        details: {
          route_count: policy.routes.length,
          enabled_route_count: policy.routes.filter((route) => route.enabled).length,
          requested_route_count: values.routes.length,
        },
      });
      notify("success", "Communication policy updated. Verify effective routes in Communication Routes and any recipes that inherit this policy.");
      setPendingPolicyValues(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["communications-policy"] }),
        queryClient.invalidateQueries({ queryKey: ["settings"] }),
        queryClient.invalidateQueries({ queryKey: ["workflows"] }),
      ]);
    },
    onError: (error, values) => {
      logOperatorAction({
        surface: "configuration.global_communications",
        action: "save_global_policy",
        status: "failure",
        details: {
          route_count: values.routes.length,
          enabled_route_count: values.routes.filter((route) => route.enabled).length,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  if (policyQuery.isLoading) {
    return <PageLoading message="Loading communication policy." />;
  }

  if (policyQuery.isError || !policyQuery.data) {
    return <PageError message={getErrorMessage(policyQuery.error)} />;
  }

  const watchedRoutes = form.watch("routes");
  const enabledCount = watchedRoutes.filter((route) => route.enabled).length;
  const communicationTargetOptions = communicationTargetsFromPolicy(
    policyQuery.data,
    watchedRoutes,
  );
  const defaultCommunicationTarget = communicationTargetOptions[0] || "";

  return (
    <div className="page-stack">
      <PageHeader
        title="Global Communications"
        description="Define the communication routes inherited by recipes that do not supply a recipe-specific override."
      />
      <div className="editor-grid">
        <Panel
          title="Default route set"
          subtitle="This policy is optional. If it is empty, enabled recipes must define recipe-specific communication routes."
        >
          {!canEdit ? (
            <div className="helper-card">
              <strong>Read-only access</strong>
              <p>Your role can review the communication policy but only admins can change it.</p>
            </div>
          ) : null}
          <form className="form-stack" onSubmit={form.handleSubmit((values) => setPendingPolicyValues(values))}>
            <fieldset disabled={!canEdit}>
            <div className="builder-header">
              <div>
                <h4>Communication routes</h4>
                <p>Any enabled route counts. Core, Teams, Discord, and mixed route sets are all valid.</p>
              </div>
              <button
                className="ghost-button"
                disabled={!canEdit || !defaultCommunicationTarget}
                type="button"
                onClick={() => routes.append({ ...emptyCommunicationRoute(defaultCommunicationTarget), position: routes.fields.length + 1 })}
              >
                Add route
              </button>
            </div>

            <div className="builder-stack">
              {routes.fields.length ? (
                routes.fields.map((field, index) => (
                  <div className="builder-card" key={field.id}>
                    <div className="builder-card-head">
                      <strong>Route {index + 1}</strong>
                      <div className="inline-actions">
                        <button className="ghost-button" type="button" onClick={() => moveCommunicationRoute(routes, index, -1)}>
                          Up
                        </button>
                        <button className="ghost-button" type="button" onClick={() => moveCommunicationRoute(routes, index, 1)}>
                          Down
                        </button>
                        <button className="danger-button" type="button" onClick={() => routes.remove(index)}>
                          Remove
                        </button>
                      </div>
                    </div>
                    <div className="grid-two">
                      <FormField label="Route label" help="Give the route a plain-language name that operators will recognize in recipe and communication views.">
                        <input {...form.register(`routes.${index}.label` as const)} placeholder="Primary on-call route" />
                        <FieldError message={form.formState.errors.routes?.[index]?.label?.message} />
                      </FormField>
                      <FormField label="Provider" help="Choose the communication provider or destination type such as rackspace_core, teams, or discord.">
                        <select
                          {...form.register(`routes.${index}.execution_target` as const, {
                            onChange: () => form.setValue(`routes.${index}.provider_config` as any, {}),
                          })}
                        >
                          {!communicationTargetOptions.length ? (
                            <option value="">No communication providers advertised</option>
                          ) : null}
                          {communicationTargetOptions.map((target) => (
                            <option key={target} value={target}>
                              {titleize(target)}
                            </option>
                          ))}
                        </select>
                      </FormField>
                    </div>
                    <div className="grid-two">
                      <FormField label="Destination" help="Optional route target such as a queue, channel, room, or project. Leave blank when the provider uses its own default destination.">
                        <input {...form.register(`routes.${index}.destination_target` as const)} placeholder="ops-alerts" />
                      </FormField>
                      <FormField label="Enabled" help="Disabled routes are kept in the policy but are ignored by runtime dispatch.">
                        <label className="toggle-row">
                          <input type="checkbox" {...form.register(`routes.${index}.enabled` as const)} />
                          <span>Route is enabled</span>
                        </label>
                      </FormField>
                    </div>
                    <CommunicationRouteProviderConfigFields
                      form={form as ReturnType<typeof useForm<any>>}
                      basePath={`routes.${index}`}
                      executionTarget={watchedRoutes[index]?.execution_target || field.execution_target}
                    />
                  </div>
                ))
              ) : (
                <EmptyState message="No communication routes are configured. Enabled recipes will need recipe-specific communication routes." />
              )}
            </div>

            <div className="preview-card">
              <div className="eyebrow">Policy preview</div>
              <p>
                {enabledCount
                  ? `${enabledCount} enabled route(s) will open on escalation, open then close after successful auto-remediation clears, and post clear notifications after escalation clears.`
                  : "This communication policy is empty. Enabled recipes must define recipe-specific communication routes to be valid."}
              </p>
            </div>

            <div className="form-actions">
              <button className="primary-button" disabled={saveMutation.isPending} type="submit">
                {saveMutation.isPending ? "Saving..." : "Save communication policy"}
              </button>
            </div>
            </fieldset>
          </form>
        </Panel>

        <HelpRail
          title="Communication policy help"
          items={[
            {
              label: "Policy-provided providers",
              description: "Provider choices come from enabled service plugin communication routes advertised through the communication policy endpoint.",
            },
            {
              label: "Fixed lifecycle",
              description: "Inherited and recipe-specific policies share the same runtime lifecycle: open on escalation, open plus close after successful resolve, and notify only after escalation clears.",
            },
            {
              label: "Any route type",
              description: "Ticket-backed and chat-only destinations are both valid. PoundCake tracks ticket numbers when available and generic provider references otherwise.",
            },
          ]}
        />
      </div>

      <Panel title="Lifecycle summary" subtitle="What PoundCake does with the effective communication policy at runtime.">
        <div className="kv-grid">
          {Object.entries(policyQuery.data.lifecycle_summary).map(([key, value]) => (
            <KeyValue key={key} label={titleize(key.replace(/_/g, " "))} value={value} />
          ))}
        </div>
      </Panel>
      {pendingPolicyValues ? (
        <ReviewChangesDialog
          changes={reviewChangeRows(
            {
              route_count: policyQuery.data.routes.length,
              enabled_route_count: policyQuery.data.routes.filter((route) => route.enabled).length,
              providers: Array.from(new Set(policyQuery.data.routes.map((route) => route.execution_target))).join(", "),
            },
            {
              route_count: pendingPolicyValues.routes.length,
              enabled_route_count: pendingPolicyValues.routes.filter((route) => route.enabled).length,
              providers: Array.from(new Set(pendingPolicyValues.routes.map((route) => route.execution_target))).join(", "),
            },
            {
              route_count: "Routes",
              enabled_route_count: "Enabled routes",
              providers: "Providers",
            },
          )}
          confirmLabel="Save communication policy"
          impact="Recipes that inherit the global policy use this route set immediately after save."
          isPending={saveMutation.isPending}
          onCancel={() => setPendingPolicyValues(null)}
          onConfirm={() => saveMutation.mutate(pendingPolicyValues)}
          pendingLabel="Saving..."
          summary={[
            { label: "Routes", value: String(pendingPolicyValues.routes.length) },
            {
              label: "Enabled routes",
              value: String(pendingPolicyValues.routes.filter((route) => route.enabled).length),
            },
            {
              label: "Providers",
              value: pendingPolicyValues.routes.length
                ? Array.from(new Set(pendingPolicyValues.routes.map((route) => route.execution_target))).join(", ")
                : "-",
            },
          ]}
          title="Review communication policy changes"
          verificationHint="Check Communication Routes and one inherited recipe after save to confirm the intended route set is active."
        />
      ) : null}
    </div>
  );
}

function WorkflowsPage() {
  const principal = usePrincipal();
  return canManageWorkflows(principal) ? <RecipesPage /> : <RecipeStatusPage />;
}

function DirectRecipeRunsPage() {
  const principal = usePrincipal();
  const settings = useSettings();
  return (
    <div className="page-stack">
      <PageHeader title="Direct recipe runs" description="Submit a recipe or check an existing run with a provisioned recipe automation credential." />
      <div><Link to="/config/workflows">Back to workflows</Link></div>
      {!settings.auth_enabled ? (
        <PageError message="Direct recipe runs require API authentication to be enabled." />
      ) : !canManageWorkflows(principal) ? (
        <PageError message="The direct recipe runs page requires an operator or admin session." />
      ) : !window.isSecureContext || !window.crypto?.subtle ? (
        <PageError message="Open PoundCake over HTTPS or on localhost to sign direct recipe requests." />
      ) : (
        <DirectRecipeRunForms />
      )}
    </div>
  );
}

function DirectRecipeRunForms() {
  const [params] = useSearchParams();
  const idempotencyKeyId = useId();
  const [recipeId, setRecipeId] = useState(params.get("recipe") ?? "");
  const [inputs, setInputs] = useState("{}");
  const [idempotencyKey, setIdempotencyKey] = useState("");
  const [statusRecipeId, setStatusRecipeId] = useState(recipeId);
  const [orderId, setOrderId] = useState("");
  const [credential, setCredential] = useState<RecipeAutomationCredential | null>(null);
  const [receipt, setReceipt] = useState<DirectRecipeRunReceipt | null>(null);
  const [status, setStatus] = useState<DirectRecipeRunStatus | null>(null);
  const [pending, setPending] = useState<"import" | "submit" | "status" | null>(null);
  const [credentialError, setCredentialError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [statusError, setStatusError] = useState("");

  function clearCredential() {
    setCredential(null);
    setCredentialError("");
    setSubmitError("");
    setStatusError("");
    setReceipt(null);
    setStatus(null);
  }

  async function loadCredential(file: File) {
    clearCredential();
    setPending("import");
    try {
      setCredential(await importRecipeAutomationCredential(file));
    } catch (error) {
      setCredentialError(getErrorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credential || pending) return;
    const key = idempotencyKey || crypto.randomUUID();
    setIdempotencyKey(key);
    setReceipt(null);
    setSubmitError("");
    setPending("submit");
    try {
      const result = await submitDirectRecipeRun(credential, Number(recipeId), inputs, key);
      setReceipt(result);
      setStatusRecipeId(String(result.recipe_id));
      setOrderId(String(result.order_id));
      setStatus(null);
      setStatusError("");
    } catch (error) {
      setSubmitError(getErrorMessage(error));
    } finally {
      setPending(null);
    }
  }

  async function readStatus(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!credential || pending) return;
    setStatus(null);
    setStatusError("");
    setPending("status");
    try {
      setStatus(await getDirectRecipeRun(credential, Number(statusRecipeId), Number(orderId)));
    } catch (error) {
      setStatusError(getErrorMessage(error));
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <Panel title="Automation credential" subtitle="Import the exported credential for an authorized automation identity. The signing key stays in memory while this page is open.">
        <div className="form-actions">
          <FormField label="Credential file">
            <input type="file" accept=".json,application/json" disabled={pending !== null} onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void loadCredential(file);
            }} />
          </FormField>
          {credential ? (
            <button className="ghost-button" type="button" disabled={pending !== null} onClick={clearCredential}>Clear credential</button>
          ) : null}
        </div>
        {credential ? <p role="status">Loaded {credential.keyId}</p> : null}
        {credentialError ? <div role="alert"><PageError message={credentialError} compact /></div> : null}
      </Panel>
      <div className="grid-two">
        <Panel title="Submit run" subtitle="The automation identity needs a grant for the selected recipe.">
          <form className="form-stack" onSubmit={submit}>
            <FormField label="Recipe ID">
              <input required type="number" min={1} max={2147483647} value={recipeId} onChange={(event) => setRecipeId(event.target.value)} />
            </FormField>
            <FormField label="Inputs (JSON)">
              <textarea rows={5} value={inputs} onChange={(event) => setInputs(event.target.value)} />
            </FormField>
            <div className="form-field">
              <div className="field-label">
                <label htmlFor={idempotencyKeyId}>Idempotency key</label>
                <HelpBubble label="Idempotency key" help="Leave blank to generate a key. Reuse that key with the same inputs to retry. Clear it before starting a new run." />
              </div>
              <input id={idempotencyKeyId} value={idempotencyKey} maxLength={128} onChange={(event) => setIdempotencyKey(event.target.value)} />
            </div>
            <div className="form-actions">
              <button className="primary-button" type="submit" disabled={!credential || pending !== null}>
                {pending === "submit" ? "Submitting…" : "Submit run"}
              </button>
            </div>
          </form>
          {submitError ? <div role="alert"><PageError message={submitError} compact /></div> : null}
          {receipt ? <p role="status">Accepted order {receipt.order_id} for recipe {receipt.recipe_id}. Request ID {receipt.req_id}.</p> : null}
        </Panel>
        <Panel title="Run status" subtitle="Use the automation identity that submitted the run.">
          <form className="form-stack" onSubmit={readStatus}>
            <FormField label="Recipe ID">
              <input required type="number" min={1} max={2147483647} value={statusRecipeId} onChange={(event) => setStatusRecipeId(event.target.value)} />
            </FormField>
            <FormField label="Order ID">
              <input required type="number" min={1} max={2147483647} value={orderId} onChange={(event) => setOrderId(event.target.value)} />
            </FormField>
            <div className="form-actions">
              <button className="ghost-button" type="submit" disabled={!credential || pending !== null}>
                {pending === "status" ? "Checking…" : "Check status"}
              </button>
            </div>
          </form>
          {statusError ? <div role="alert"><PageError message={statusError} compact /></div> : null}
          {status ? (
            <div role="status">
              <p><StatusBadge status={status.state}>{titleize(status.state)}</StatusBadge> Order {status.order_id} for recipe {status.recipe_id}</p>
              <p>Submitted {formatDate(status.submitted_at)} · Updated {formatDate(status.updated_at)}</p>
              {status.finished_at ? <p>Finished {formatDate(status.finished_at)}</p> : null}
              {status.error_code ? <p>{titleize(status.error_code)}</p> : null}
              <p>Request ID {status.req_id}</p>
            </div>
          ) : null}
        </Panel>
      </div>
    </>
  );
}

function RecipeStatusPage() {
  const query = useQuery({
    queryKey: ["recipe-status"],
    queryFn: () => apiGet("/api/v1/recipes/status?limit=200", recipeStatusRecordArraySchema),
  });

  if (query.isLoading) {
    return <PageLoading message="Loading recipe status." />;
  }
  if (query.isError || !query.data) {
    return <PageError message={getErrorMessage(query.error)} />;
  }

  return (
    <div className="page-stack">
      <PageHeader title="Workflows" description="Recipe availability, steps, and communication routes." />
      <Panel title="Workflow inventory">
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Name</th><th>Status</th><th>Steps</th><th>Communication routes</th><th>Updated</th></tr>
            </thead>
            <tbody>
              {query.data.map((recipe) => (
                <tr key={recipe.id}>
                  <td>{recipe.name}</td>
                  <td>{!recipe.enabled ? "Disabled" : recipe.can_execute ? "Available" : "Unavailable"}</td>
                  <td>{recipe.step_count}</td>
                  <td>{recipe.communication_route_count}</td>
                  <td>{formatDate(recipe.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </div>
  );
}

function RecipesPage() {
  const notify = useToast();
  const principal = usePrincipal();
  const settings = useSettings();
  const queryClient = useQueryClient();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState<RecipeRecord | null>(null);
  const [pendingWorkflowValues, setPendingWorkflowValues] = useState<z.infer<typeof workflowSchema> | null>(null);
  const [mode, setMode] = useState<"simple" | "advanced">("simple");
  const canEdit = canManageWorkflows(principal);
  const canClear = canManageAccess(principal);

  const recipesQuery = useQuery({
    queryKey: ["workflows"],
    queryFn: () => apiGet("/api/v1/recipes/?limit=200", recipeRecordArraySchema),
  });
  const actionsQuery = useQuery({
    queryKey: ["actions"],
    queryFn: () => apiGet("/api/v1/service-registry/ingredients?limit=500", ingredientRecordArraySchema),
  });
  const policyQuery = useQuery({
    queryKey: ["communications-policy"],
    queryFn: () => apiGet("/api/v1/communications/policy", communicationPolicyRecordSchema),
  });
  const exportWorkflowsMutation = useMutation({
    mutationFn: () => apiPost("/api/v1/repo-sync/workflows/export", repoSyncResponseSchema),
    onSuccess: (result) => notify("success", formatRepoSyncMessage(result)),
    onError: (error) => notify("error", getErrorMessage(error)),
  });
  const importWorkflowsMutation = useMutation({
    mutationFn: () => apiPost("/api/v1/repo-sync/workflows/import", repoSyncResponseSchema),
    onSuccess: async (result) => {
      notify("success", formatRepoSyncMessage(result));
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });
  const clearWorkflowsMutation = useMutation({
    mutationFn: () => apiDelete("/api/v1/repo-sync/workflows", deleteResponseSchema),
    onSuccess: async (result) => {
      notify("success", result.message || "User-facing workflows disabled.");
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });

  const form = useForm<WorkflowFormInput, unknown, WorkflowFormValues>({
    resolver: zodResolver(workflowSchema),
    defaultValues: {
      name: "",
      description: "",
      enabled: true,
      clear_timeout_sec: "",
      direct_execution_enabled: false,
      direct_execution_schema_json: compactJson(EMPTY_DIRECT_INPUT_SCHEMA),
      edit_step_payload_as_json: false,
      communications_mode: settings.global_communications_configured ? "inherit" : "local",
      communications_routes: [],
      recipe_ingredients: [
        {
          ingredient_id: 0,
          step_order: 1,
          on_success: "continue",
          run_phase: "both",
          run_condition: "always",
          parallel_group: 0,
          depth: 0,
          operation: "",
          service_payload_values: {},
          execution_parameters_override_text: "",
        },
      ],
    },
  });

  const steps = useFieldArray({
    control: form.control,
    name: "recipe_ingredients",
  });
  const communicationRoutes = useFieldArray({
    control: form.control,
    name: "communications_routes",
  });

  const refreshWorkflows = async () => {
    await queryClient.invalidateQueries({ queryKey: ["workflows"] });
    await queryClient.refetchQueries({
      queryKey: ["workflows"],
      exact: true,
      type: "active",
    });
  };

  const refreshActions = async () => {
    await queryClient.invalidateQueries({ queryKey: ["actions"] });
    await queryClient.refetchQueries({
      queryKey: ["actions"],
      exact: true,
      type: "active",
    });
  };

  const openCreateWorkflowDialog = () => {
    setEditingWorkflow(null);
    resetWorkflowForm(form, steps, communicationRoutes, settings.global_communications_configured);
    setMode("simple");
    setEditorOpen(true);
  };

  const openEditWorkflowDialog = (workflow: RecipeRecord) => {
    setEditingWorkflow(workflow);
    setEditorOpen(true);
  };

  const closeWorkflowDialog = () => {
    setEditorOpen(false);
    setEditingWorkflow(null);
    setPendingWorkflowValues(null);
    resetWorkflowForm(form, steps, communicationRoutes, settings.global_communications_configured);
    setMode("simple");
  };

  useEffect(() => {
    if (!editingWorkflow) {
      return;
    }
    form.reset({
      name: editingWorkflow.name,
      description: editingWorkflow.description || "",
      enabled: editingWorkflow.enabled,
      clear_timeout_sec: editingWorkflow.clear_timeout_sec ? String(editingWorkflow.clear_timeout_sec) : "",
      direct_execution_enabled: editingWorkflow.direct_execution?.enabled ?? false,
      direct_execution_schema_json: compactJson(
        editingWorkflow.direct_execution?.input_schema ?? EMPTY_DIRECT_INPUT_SCHEMA,
      ),
      edit_step_payload_as_json: Boolean(editingWorkflow.direct_execution),
      communications_mode: editingWorkflow.communications.mode,
      communications_routes:
        editingWorkflow.communications.mode === "local"
          ? editingWorkflow.communications.routes.map((route) => ({
              id: route.id,
              label: route.label,
              execution_target: route.execution_target,
              destination_target: route.destination_target || "",
              provider_config: normalizeProviderConfigForForm(route.execution_target, route.provider_config),
              enabled: route.enabled,
              position: route.position,
            }))
          : [],
      recipe_ingredients: editingWorkflow.recipe_ingredients.map((step) => ({
        ...workflowStepFormDefaults(
          actionsQuery.data?.find((action) => action.id === step.ingredient_id),
          step.service_exec_parameters_override || step.execution_parameters_override || null,
          step.service_payload || null,
        ),
        ingredient_id: step.ingredient_id,
        step_order: step.step_order,
        on_success: step.on_success,
        run_phase: step.run_phase,
        run_condition: step.run_condition,
        parallel_group: step.parallel_group,
        depth: step.depth,
        service_payload_json: step.execution_payload_override ? compactJson(step.execution_payload_override) : "",
        service_exec_expected_secs: step.service_exec_expected_secs,
        service_exec_timeout: step.service_exec_timeout,
        service_exec_expected_outcome: step.service_exec_expected_outcome,
        execution_parameters_override_text: step.execution_parameters_override
          ? compactJson(step.execution_parameters_override)
          : "",
      })),
    });
  }, [actionsQuery.data, editingWorkflow, form]);

  useEffect(() => {
    if (editingWorkflow || settings.global_communications_configured) {
      return;
    }
    if (form.getValues("communications_mode") === "inherit") {
      form.setValue("communications_mode", "local");
    }
  }, [editingWorkflow, form, settings.global_communications_configured]);

  const saveMutation = useMutation({
    mutationFn: async (values: z.infer<typeof workflowSchema>) => {
      logOperatorAction({
        surface: "configuration.recipes",
        action: editingWorkflow ? "update_recipe" : "create_recipe",
        status: "attempt",
        target: editingWorkflow ? String(editingWorkflow.id) : values.name,
        details: {
          name: values.name,
          enabled: values.enabled,
          communications_mode: values.communications_mode,
          route_count: values.communications_routes.length,
          step_count: values.recipe_ingredients.length,
        },
      });
      if (values.enabled && values.communications_mode === "inherit" && !settings.global_communications_configured) {
        throw new Error("Configure a communication policy or switch this recipe to recipe-specific communication routes.");
      }
      if (values.enabled && values.communications_mode === "local" && !values.communications_routes.some((route) => route.enabled)) {
        throw new Error("Enabled recipes need at least one enabled recipe-specific communication route.");
      }
      const currentDirectExecution = editingWorkflow?.direct_execution;
      const directExecution = values.direct_execution_enabled || currentDirectExecution
        ? {
            enabled: values.direct_execution_enabled,
            input_schema: parseOptionalJson(values.direct_execution_schema_json, "Direct execution input schema")
              ?? EMPTY_DIRECT_INPUT_SCHEMA,
          }
        : undefined;
      const payload = {
        name: values.name,
        description: values.description || null,
        enabled: values.enabled,
        clear_timeout_sec: values.clear_timeout_sec ? Number(values.clear_timeout_sec) : null,
        direct_execution: JSON.stringify(directExecution) === JSON.stringify(currentDirectExecution ?? undefined)
          ? undefined
          : directExecution,
        communications: {
          mode: values.communications_mode,
          routes:
            values.communications_mode === "local"
              ? values.communications_routes.map((route, index) => ({
                  id: route.id || undefined,
                  label: route.label,
                  execution_target: route.execution_target,
                  destination_target: route.destination_target || "",
                  provider_config: route.provider_config || {},
                  enabled: route.enabled,
                  position: index + 1,
                }))
              : [],
        },
        recipe_ingredients: values.recipe_ingredients.map((step, index) => ({
          ingredient_id: Number(step.ingredient_id),
          step_order: index + 1,
          on_success: step.on_success,
          parallel_group: step.parallel_group,
          depth: step.depth,
          service_payload: values.edit_step_payload_as_json
            ? parseOptionalJson(step.service_payload_json, "Step payload JSON") ?? null
            : buildServicePayloadForStep(
                step,
                actionsQuery.data?.find((action) => action.id === Number(step.ingredient_id)),
              ),
          service_exec_expected_secs: step.service_exec_expected_secs,
          service_exec_timeout: step.service_exec_timeout,
          service_exec_expected_outcome: step.service_exec_expected_outcome,
          service_exec_parameters_override: buildExecutionParametersForStep(
            step,
            actionsQuery.data?.find((action) => action.id === Number(step.ingredient_id)),
            parseOptionalJson(step.execution_parameters_override_text, "Step override JSON") || null,
          ),
          run_phase: step.run_phase,
          run_condition: step.run_condition,
        })),
      };
      if (editingWorkflow) {
        return apiPut(
          `/api/v1/recipes/${editingWorkflow.id}`,
          recipeRecordSchema,
          recipeUpdateRequestSchema.parse(payload),
        );
      }
      return apiPost("/api/v1/recipes/", recipeRecordSchema, recipeCreateRequestSchema.parse(payload));
    },
    onSuccess: async (_result, values) => {
      logOperatorAction({
        surface: "configuration.recipes",
        action: editingWorkflow ? "update_recipe" : "create_recipe",
        status: "success",
        target: editingWorkflow ? String(editingWorkflow.id) : values.name,
        details: {
          name: values.name,
          enabled: values.enabled,
          communications_mode: values.communications_mode,
          route_count: values.communications_routes.length,
          step_count: values.recipe_ingredients.length,
        },
      });
      notify("success", `${editingWorkflow ? "Recipe updated" : "Recipe created"}. Verify Orders or recipe inventory if this workflow is already in operator rotation.`);
      closeWorkflowDialog();
      await Promise.all([
        refreshWorkflows(),
        queryClient.invalidateQueries({ queryKey: ["communications-policy"] }),
      ]);
    },
    onError: (error, values) => {
      logOperatorAction({
        surface: "configuration.recipes",
        action: editingWorkflow ? "update_recipe" : "create_recipe",
        status: "failure",
        target: editingWorkflow ? String(editingWorkflow.id) : values?.name,
        details: {
          name: values?.name || null,
          enabled: values?.enabled ?? null,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (workflowId: number) => apiDelete(`/api/v1/recipes/${workflowId}`, deleteResponseSchema),
    onSuccess: async () => {
      notify("success", "Recipe deleted.");
      closeWorkflowDialog();
      await refreshWorkflows();
    },
    onError: (error) => notify("error", getErrorMessage(error)),
  });

  if (recipesQuery.isLoading || actionsQuery.isLoading || policyQuery.isLoading) {
    return <PageLoading message="Loading recipes, ingredient templates, and builder controls." />;
  }

  if (recipesQuery.isError || actionsQuery.isError || policyQuery.isError || !recipesQuery.data || !actionsQuery.data || !policyQuery.data) {
    return <PageError message={getErrorMessage(recipesQuery.error || actionsQuery.error || policyQuery.error)} />;
  }

  const availableActions = actionsQuery.data.filter((action) => !isCommunicationAction(action));
  const watchedSteps = form.watch("recipe_ingredients");
  const directExecutionEnabled = form.watch("direct_execution_enabled");
  const editStepPayloadAsJson = form.watch("edit_step_payload_as_json");
  const watchedCommunicationMode = form.watch("communications_mode");
  const watchedCommunicationRoutes = form.watch("communications_routes");
  const communicationTargetOptions = communicationTargetsFromPolicy(
    policyQuery.data,
    watchedCommunicationRoutes,
  );
  const defaultCommunicationTarget = communicationTargetOptions[0] || "";
  const workflowPreview = buildWorkflowPreview(
    watchedSteps,
    availableActions,
    form.watch("name"),
    watchedCommunicationMode,
    watchedCommunicationMode === "local" ? watchedCommunicationRoutes : policyQuery.data.routes,
  );

  return (
    <div className="page-stack">
      <PageHeader
        title="Workflows"
        description="Build reusable remediation and utility workflows, then choose whether they inherit the global communications policy or define workflow-specific routes."
      />
      {settings.auth_enabled ? <div><Link className="ghost-button" to="/config/workflows/direct-runs">Direct recipe runs</Link></div> : null}
      <Panel
        title="Repo sync"
        subtitle="Export user-facing workflows as YAML and open a GitHub PR. Import resolves steps against plugin ingredient templates; it does not create actions."
      >
        <div className="form-actions">
          <button className="ghost-button" disabled={!canEdit || exportWorkflowsMutation.isPending} type="button" onClick={() => exportWorkflowsMutation.mutate()}>
            {exportWorkflowsMutation.isPending ? "Exporting..." : "Export to repo"}
          </button>
          <button className="ghost-button" disabled={!canEdit || importWorkflowsMutation.isPending} type="button" onClick={() => importWorkflowsMutation.mutate()}>
            {importWorkflowsMutation.isPending ? "Importing..." : "Import from repo"}
          </button>
          <button className="danger-button" disabled={!canClear || clearWorkflowsMutation.isPending} type="button" onClick={() => clearWorkflowsMutation.mutate()}>
            {clearWorkflowsMutation.isPending ? "Disabling..." : "Disable user workflows"}
          </button>
        </div>
        <p className="login-note">Repo path: {settings.git_workflows_path || "poundcake/workflows"} on {settings.git_repo_url || "the configured GitHub repository"}.</p>
      </Panel>
      <Panel
        title="Workflow Inventory"
        subtitle={`${recipesQuery.data.length} workflows loaded. Select a workflow to edit it or remove it when it is no longer used.`}
        actions={
          <button
            className="primary-button"
            disabled={!canEdit}
            type="button"
            onClick={openCreateWorkflowDialog}
          >
            Create recipe
          </button>
        }
      >
        {!canEdit ? (
          <div className="helper-card">
            <strong>Read-only access</strong>
            <p>Your role can inspect recipes, but only operators can change them.</p>
          </div>
        ) : null}
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Description</th>
                <th>Enabled</th>
                <th>Communication Routes</th>
                <th>Steps</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {recipesQuery.data.map((workflow) => (
                <tr className={workflow.enabled ? undefined : "workflow-row-disabled"} key={workflow.id}>
                  <td className="text-cell strong-cell">{workflow.name}</td>
                  <td className="text-cell muted-cell">{workflow.description || "-"}</td>
                  <td>
                    <StatusBadge status={workflow.enabled ? "active" : "canceled"}>
                      {workflow.enabled ? "enabled" : "disabled"}
                    </StatusBadge>
                  </td>
                  <td>
                    {workflow.communications.mode === "local"
                      ? `${workflow.communications.routes.filter((route) => route.enabled).length} recipe route(s)`
                      : workflow.communications.routes.filter((route) => route.enabled).length
                        ? `${workflow.communications.routes.filter((route) => route.enabled).length} policy route(s)`
                        : "none"}
                  </td>
                  <td>{workflow.recipe_ingredients.length}</td>
                  <td>{formatDate(workflow.updated_at)}</td>
                  <td className="action-cell">
                    {settings.auth_enabled && workflow.enabled && workflow.direct_execution?.enabled ? (
                      <Link className="ghost-button" to={`/config/workflows/direct-runs?recipe=${workflow.id}`}>Run</Link>
                    ) : null}
                    <button
                      className="ghost-button"
                      disabled={!canEdit}
                      type="button"
                      onClick={() => openEditWorkflowDialog(workflow)}
                    >
                      Edit
                    </button>
                    <button
                      className="danger-button"
                      disabled={!canEdit}
                      type="button"
                      onClick={() => {
                        if (window.confirm(`Delete recipe "${workflow.name}"?`)) {
                          deleteMutation.mutate(workflow.id);
                        }
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {editorOpen ? (
        <div aria-modal="true" className="dialog-backdrop" role="dialog">
          <div className="dialog-card dialog-card-wide">
            <div className="panel-head">
              <div>
                <h4>{editingWorkflow ? `Edit ${editingWorkflow.name}` : "Create recipe"}</h4>
                <p>Simple mode keeps the common path short. Advanced mode exposes execution plumbing when you need it.</p>
              </div>
            </div>
            {!canEdit ? (
              <div className="helper-card">
                <strong>Read-only access</strong>
                <p>Your role can inspect recipes, but only operators can change them.</p>
              </div>
            ) : null}
            <div className="mode-toggle">
              <button
                className={mode === "simple" ? "primary-button" : "ghost-button"}
                disabled={!canEdit}
                onClick={() => setMode("simple")}
                type="button"
              >
                Simple
              </button>
              <button
                className={mode === "advanced" ? "primary-button" : "ghost-button"}
                disabled={!canEdit}
                onClick={() => setMode("advanced")}
                type="button"
              >
                Advanced
              </button>
            </div>

            <form className="form-stack" onSubmit={form.handleSubmit((values) => setPendingWorkflowValues(values))}>
              <fieldset disabled={!canEdit}>
                <div className="grid-two">
                  <FormField label="Recipe name" help="Use the alert or handling pattern name operators will recognize.">
                    <input {...form.register("name")} placeholder="Node filesystem response" />
                    <FieldError message={form.formState.errors.name?.message} />
                  </FormField>
                  <FormField label="Resolve wait (sec)" help="How long PoundCake should wait before resolve-side handling applies.">
                    <input {...form.register("clear_timeout_sec")} placeholder="300" />
                  </FormField>
                </div>
                <FormField label="Description" help="Explain the intent so responders can understand why this recipe exists.">
                  <textarea {...form.register("description")} rows={3} />
                </FormField>
                <FormField label="Enabled" help="Disable a recipe without deleting it when you want to keep its history and structure.">
                  <label className="toggle-row">
                    <input type="checkbox" {...form.register("enabled")} />
                    <span>Recipe is enabled</span>
                  </label>
                </FormField>

                <FormField label="Direct execution" help="Allow automation identities with a grant for this recipe to submit runs.">
                  <label className="toggle-row">
                    <input type="checkbox" {...form.register("direct_execution_enabled", {
                      onChange: (event) => {
                        if (!event.target.checked || form.getValues("edit_step_payload_as_json")) return;
                        form.getValues("recipe_ingredients").forEach((step, index) => {
                          const action = availableActions.find((item) => item.id === step.ingredient_id);
                          const payload = buildServicePayloadForStep(step, action);
                          const path = `recipe_ingredients.${index}.service_payload_json` as const;
                          if (!form.getValues(path) || form.getFieldState(`recipe_ingredients.${index}.service_payload_values`).isDirty) {
                            form.setValue(path, payload ? compactJson(payload) : "");
                          }
                        });
                        form.setValue("edit_step_payload_as_json", true);
                      },
                    })} />
                    <span>Allow direct recipe runs</span>
                  </label>
                </FormField>
                {directExecutionEnabled ? (
                  <FormField label="Direct execution input schema" help="Enter a JSON Schema for an object with additionalProperties set to false.">
                    <textarea {...form.register("direct_execution_schema_json")} rows={5} />
                  </FormField>
                ) : null}

                <div className="builder-header">
                  <div>
                    <h4>Communication Routes</h4>
                    <p>Communication routes are policy-driven. Use the inherited policy or replace it with recipe-specific routes.</p>
                  </div>
                </div>

                <div className="builder-stack">
                  <div className="builder-card">
                    <div className="grid-two">
                      <FormField label="Communications source" help="Use the inherited route set when possible, or replace it entirely for this recipe with recipe-specific communication routes.">
                        <select {...form.register("communications_mode")}>
                          <option value="inherit">Use communication policy</option>
                          <option value="local">Use recipe-specific routes</option>
                        </select>
                      </FormField>
                      <div className="helper-card">
                        <strong>Current effective policy</strong>
                        <p>
                          {watchedCommunicationMode === "inherit"
                            ? policyQuery.data.configured
                              ? `${policyQuery.data.routes.filter((route) => route.enabled).length} inherited route(s) are available to this recipe.`
                              : "No communication routes are configured yet. Switch this recipe to recipe-specific routes before enabling it."
                            : `${watchedCommunicationRoutes.filter((route) => route.enabled).length} recipe-specific route(s) are currently enabled.`}
                        </p>
                      </div>
                    </div>

                    {watchedCommunicationMode === "inherit" ? (
                      policyQuery.data.routes.length ? (
                        <div className="route-grid">
                          {policyQuery.data.routes.map((route) => (
                            <div className="route-card" key={route.id}>
                              <div className="route-card-head">
                                <strong>{route.label}</strong>
                                <StatusBadge status={route.enabled ? "active" : "canceled"}>
                                  {route.enabled ? "enabled" : "disabled"}
                                </StatusBadge>
                              </div>
                              <KeyValue label="Provider" value={route.execution_target} />
                              <KeyValue label="Destination" value={route.destination_target || "-"} />
                              <DetailList compact>
                                <DetailRow label="Route config" value={providerConfigSummary(route.execution_target, route.provider_config)} />
                              </DetailList>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <EmptyState message="No communication routes are configured. Use recipe-specific routes or configure the communication policy first." />
                      )
                    ) : (
                      <>
                        <div className="builder-header">
                          <div>
                            <h4>Recipe-specific routes</h4>
                            <p>These routes replace the inherited policy entirely for this recipe.</p>
                          </div>
                          <button
                            className="ghost-button"
                            disabled={!defaultCommunicationTarget}
                            type="button"
                            onClick={() =>
                              communicationRoutes.append({
                                ...emptyCommunicationRoute(defaultCommunicationTarget),
                                position: communicationRoutes.fields.length + 1,
                              })
                            }
                          >
                            Add route
                          </button>
                        </div>

                        <div className="builder-stack">
                          {communicationRoutes.fields.length ? (
                            communicationRoutes.fields.map((field, index) => (
                              <div className="builder-card" key={field.id}>
                                <div className="builder-card-head">
                                  <strong>Route {index + 1}</strong>
                                  <div className="inline-actions">
                                    <button className="ghost-button" type="button" onClick={() => moveCommunicationRoute(communicationRoutes, index, -1)}>
                                      Up
                                    </button>
                                    <button className="ghost-button" type="button" onClick={() => moveCommunicationRoute(communicationRoutes, index, 1)}>
                                      Down
                                    </button>
                                    <button className="danger-button" type="button" onClick={() => communicationRoutes.remove(index)}>
                                      Remove
                                    </button>
                                  </div>
                                </div>
                                <div className="grid-two">
                                  <FormField label="Route label" help="Name this route the way operators will recognize it later in order and communication history.">
                                    <input {...form.register(`communications_routes.${index}.label` as const)} placeholder="Primary escalation route" />
                                    <FieldError message={form.formState.errors.communications_routes?.[index]?.label?.message} />
                                  </FormField>
                                  <FormField label="Provider" help="Provider or destination type such as rackspace_core, teams, or discord.">
                                    <select
                                      {...form.register(`communications_routes.${index}.execution_target` as const, {
                                        onChange: () =>
                                          form.setValue(`communications_routes.${index}.provider_config` as any, {}),
                                      })}
                                    >
                                      {!communicationTargetOptions.length ? (
                                        <option value="">No communication providers advertised</option>
                                      ) : null}
                                      {communicationTargetOptions.map((target) => (
                                        <option key={target} value={target}>
                                          {titleize(target)}
                                        </option>
                                      ))}
                                    </select>
                                  </FormField>
                                </div>
                                <div className="grid-two">
                                  <FormField label="Destination" help="Optional queue, channel, project, or room for this route.">
                                    <input {...form.register(`communications_routes.${index}.destination_target` as const)} placeholder="ops-alerts" />
                                  </FormField>
                                  <FormField label="Enabled" help="Disabled routes stay in the recipe definition but do not run.">
                                    <label className="toggle-row">
                                      <input type="checkbox" {...form.register(`communications_routes.${index}.enabled` as const)} />
                                      <span>Route is enabled</span>
                                    </label>
                                  </FormField>
                                </div>
                                <CommunicationRouteProviderConfigFields
                                  form={form as ReturnType<typeof useForm<any>>}
                                  basePath={`communications_routes.${index}`}
                                  executionTarget={watchedCommunicationRoutes[index]?.execution_target || field.execution_target}
                                />
                              </div>
                            ))
                          ) : (
                            <EmptyState message="Add at least one route if this recipe should override the communication policy." />
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div className="builder-header">
                  <div>
                    <h4>Recipe Steps</h4>
                    <p>Recipe steps should focus on remediation and utility logic. Communication routes are managed separately above.</p>
                  </div>
                  <button
                    className="ghost-button"
                    type="button"
                    onClick={() =>
                      steps.append({
                        ingredient_id: 0,
                        step_order: steps.fields.length + 1,
                        on_success: "continue",
                        run_phase: "both",
                        run_condition: "always",
                        parallel_group: 0,
                        depth: 0,
                        operation: "",
                        service_payload_values: {},
                        execution_parameters_override_text: "",
                      })
                    }
                  >
                    Add step
                  </button>
                </div>

                <div className="builder-stack">
                  {steps.fields.map((field, index) => (
                    <div className="builder-card" key={field.id}>
                      <div className="builder-card-head">
                        <strong>Step {index + 1}</strong>
                        <div className="inline-actions">
                          <button className="ghost-button" type="button" onClick={() => moveField(steps, index, -1)}>
                            Up
                          </button>
                          <button className="ghost-button" type="button" onClick={() => moveField(steps, index, 1)}>
                            Down
                          </button>
                          <button className="danger-button" type="button" onClick={() => steps.remove(index)}>
                            Remove
                          </button>
                        </div>
                      </div>
                      <div className="grid-three">
                        <FormField label="Ingredient Template" help="The reusable ingredient template this recipe step will run.">
                          <select
                            {...form.register(`recipe_ingredients.${index}.ingredient_id` as const, {
                              valueAsNumber: true,
                              onChange: (event) => {
                                const action = availableActions.find((item) => item.id === Number(event.target.value));
                                form.setValue(`recipe_ingredients.${index}.service_payload_json` as const, "");
                                form.setValue(`recipe_ingredients.${index}.service_exec_expected_secs` as const, null);
                                form.setValue(`recipe_ingredients.${index}.service_exec_timeout` as const, null);
                                form.setValue(`recipe_ingredients.${index}.service_exec_expected_outcome` as const, undefined);
                                const defaults = workflowStepFormDefaults(action);
                                form.setValue(`recipe_ingredients.${index}.operation` as const, defaults.operation || "");
                                form.setValue(
                                  `recipe_ingredients.${index}.service_payload_values` as const,
                                  defaults.service_payload_values || {},
                                );
                              },
                            })}
                          >
                            <option value={0}>Choose an ingredient template</option>
                            {availableActions.map((action) => (
                              <option key={action.id} value={action.id}>
                                {action.task_key_template} ({titleize(action.execution_target)})
                              </option>
                            ))}
                          </select>
                        </FormField>
                        <OperationField
                          action={availableActions.find((item) => item.id === Number(watchedSteps[index]?.ingredient_id))}
                          form={form}
                          index={index}
                        />
                        <FormField label="Run phase" help="Choose whether this runs when the alert fires, resolves, or both.">
                          <select {...form.register(`recipe_ingredients.${index}.run_phase` as const)}>
                            <option value="firing">firing</option>
                            <option value="resolving">resolving</option>
                            <option value="both">both</option>
                          </select>
                        </FormField>
                        <FormField label="Run condition" help="Fine-grained control over whether this step runs after success, failure, timeout, or always.">
                          <select {...form.register(`recipe_ingredients.${index}.run_condition` as const)}>
                            <option value="always">always</option>
                            <option value="remediation_failed">remediation_failed</option>
                            <option value="clear_timeout_expired">clear_timeout_expired</option>
                            <option value="resolved_after_success">resolved_after_success</option>
                            <option value="resolved_after_failure">resolved_after_failure</option>
                            <option value="resolved_after_no_remediation">resolved_after_no_remediation</option>
                            <option value="resolved_after_timeout">resolved_after_timeout</option>
                          </select>
                        </FormField>
                      </div>
                      {editStepPayloadAsJson ? (
                        <FormField label="Step payload JSON" help="Override the template payload with a JSON object. Direct input references require JSON defaults.">
                          <textarea {...form.register(`recipe_ingredients.${index}.service_payload_json` as const)} rows={4} />
                        </FormField>
                      ) : (
                        <ServicePayloadFields
                          action={availableActions.find((item) => item.id === Number(watchedSteps[index]?.ingredient_id))}
                          form={form}
                          index={index}
                        />
                      )}
                      <div className="grid-two">
                        <FormField label="On success" help="Continue keeps the recipe moving; stop ends the recipe after this step succeeds.">
                          <select {...form.register(`recipe_ingredients.${index}.on_success` as const)}>
                            <option value="continue">continue</option>
                            <option value="stop">stop</option>
                          </select>
                        </FormField>
                        {mode === "advanced" ? (
                          <FormField label="Override JSON" help="Optional execution-parameter override for this specific step invocation.">
                            <textarea {...form.register(`recipe_ingredients.${index}.execution_parameters_override_text` as const)} rows={3} />
                          </FormField>
                        ) : (
                          <div className="helper-card">
                            <strong>Plain-English step</strong>
                            <p>{describeWorkflowStep(watchedSteps[index], availableActions)}</p>
                          </div>
                        )}
                      </div>
                      {mode === "advanced" ? (
                        <div className="grid-two">
                          <FormField label="Parallel group" help="Steps with the same group can be planned together. Use 0 for default sequential handling.">
                            <input
                              type="number"
                              min={0}
                              {...form.register(`recipe_ingredients.${index}.parallel_group` as const, {
                                valueAsNumber: true,
                              })}
                            />
                          </FormField>
                          <FormField label="Depth" help="Execution depth for more advanced branching patterns. Leave at 0 for standard ordered recipes.">
                            <input
                              type="number"
                              min={0}
                              {...form.register(`recipe_ingredients.${index}.depth` as const, {
                                valueAsNumber: true,
                              })}
                            />
                          </FormField>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>

                <div className="preview-card">
                  <div className="eyebrow">Recipe preview</div>
                  <p>{workflowPreview}</p>
                </div>

                <div className="form-actions">
                  <button className="ghost-button" type="button" onClick={closeWorkflowDialog}>
                    Cancel
                  </button>
                  <button className="primary-button" disabled={saveMutation.isPending} type="submit">
                    {saveMutation.isPending ? "Saving..." : editingWorkflow ? "Save recipe" : "Create recipe"}
                  </button>
                </div>
              </fieldset>
            </form>
          </div>
        </div>
      ) : null}
      {pendingWorkflowValues ? (
        <ReviewChangesDialog
          changes={reviewChangeRows(
            {
              name: editingWorkflow?.name,
              enabled: editingWorkflow?.enabled,
              direct_execution: editingWorkflow?.direct_execution?.enabled ?? false,
              communications_mode: editingWorkflow?.communications.mode,
              enabled_routes: editingWorkflow?.communications.routes.filter((route) => route.enabled).length,
              step_count: editingWorkflow?.recipe_ingredients.length,
              clear_timeout_sec: editingWorkflow?.clear_timeout_sec,
            },
            {
              name: pendingWorkflowValues.name,
              enabled: pendingWorkflowValues.enabled,
              direct_execution: pendingWorkflowValues.direct_execution_enabled,
              communications_mode: pendingWorkflowValues.communications_mode,
              enabled_routes: pendingWorkflowValues.communications_routes.filter((route) => route.enabled).length,
              step_count: pendingWorkflowValues.recipe_ingredients.length,
              clear_timeout_sec: pendingWorkflowValues.clear_timeout_sec,
            },
            {
              name: "Recipe",
              enabled: "Enabled",
              communications_mode: "Communications",
              enabled_routes: "Enabled routes",
              step_count: "Steps",
              clear_timeout_sec: "Resolve wait (sec)",
              direct_execution: "Direct execution",
            },
          )}
          confirmLabel={editingWorkflow ? "Save recipe" : "Create recipe"}
          impact={pendingWorkflowValues.enabled
            ? "If this recipe is enabled, new matching work can use the updated route and step definitions immediately."
            : "This saves the recipe definition without activating it for new work."}
          isPending={saveMutation.isPending}
          onCancel={() => setPendingWorkflowValues(null)}
          onConfirm={() => saveMutation.mutate(pendingWorkflowValues)}
          pendingLabel="Saving..."
          summary={[
            { label: "Recipe", value: pendingWorkflowValues.name || "(unnamed)" },
            { label: "Enabled", value: reviewValue(pendingWorkflowValues.enabled) },
            { label: "Communications", value: pendingWorkflowValues.communications_mode },
            {
              label: "Enabled routes",
              value: String(pendingWorkflowValues.communications_routes.filter((route) => route.enabled).length),
            },
            { label: "Steps", value: String(pendingWorkflowValues.recipe_ingredients.length) },
          ]}
          title={editingWorkflow ? "Review recipe changes" : "Review new recipe"}
          verificationHint="Check Recipe Inventory after save and verify any affected Orders if this recipe is already enabled."
        />
      ) : null}
    </div>
  );
}

function IngredientTemplatesPage() {
  const canEdit = canManageWorkflows(usePrincipal());
  const actionsQuery = useQuery({
    queryKey: ["ingredient-status"],
    queryFn: () => apiGet("/api/v1/service-registry/ingredients/status?limit=500", ingredientStatusRecordArraySchema),
  });

  if (actionsQuery.isLoading) {
    return <PageLoading message="Loading ingredient templates." />;
  }

  if (actionsQuery.isError || !actionsQuery.data) {
    return <PageError message={getErrorMessage(actionsQuery.error)} />;
  }

  return (
    <div className="page-stack">
      <PageHeader
        title="Actions"
        description="Plugin-provided action templates for workflow steps. Templates are registered by plugins; pick one in a workflow and fill its payload (for example a StackStorm action_ref). Communication routes live in Global Communications and the workflow communications section."
      />
      <Panel
        title="Action Inventory"
        subtitle={`${actionsQuery.data.length} plugin templates loaded. Use one in a workflow; custom StackStorm work is a stackstorm-action-execution step with action_ref.`}
      >
        {Object.entries(
          actionsQuery.data.reduce<Record<string, typeof actionsQuery.data>>((groups, action) => {
            const key = action.service_type;
            groups[key] = groups[key] ? [...groups[key], action] : [action];
            return groups;
          }, {}),
        ).map(([plugin, actions]) => (
          <div className="form-stack" key={plugin}>
            <div className="section-heading">
              <h4>{titleize(plugin)}</h4>
              <span className="login-note">{actions.length} template(s)</span>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Template</th>
                    <th>Exec</th>
                    <th>Purpose</th>
                    <th>Blocking</th>
                    {canEdit ? <th /> : null}
                  </tr>
                </thead>
                <tbody>
                  {actions.map((action) => (
                    <tr key={action.id}>
                      <td>{action.task_key_template}</td>
                      <td>{action.service_exec}</td>
                      <td>{action.ingredient_purpose}</td>
                      <td>{String(action.is_blocking)}</td>
                      {canEdit ? (
                        <td>
                          <Link className="ghost-button" to={`/config/workflows?ingredient=${action.id}`}>
                            Use in workflow
                          </Link>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </Panel>
    </div>
  );
}

function AccessPage() {
  const principal = usePrincipal();
  const settings = useSettings();
  const notify = useToast();
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState<string>(
    settings.auth_providers.find((item) => item.name !== "local" && item.name !== "service")?.name || "",
  );
  const [bindingType, setBindingType] = useState<"group" | "user">("group");
  const [role, setRole] = useState<"reader" | "operator" | "admin">("reader");
  const [externalGroup, setExternalGroup] = useState("");
  const [selectedPrincipalId, setSelectedPrincipalId] = useState("");
  const [search, setSearch] = useState("");
  const [pendingCreateReview, setPendingCreateReview] = useState<{
    payload: Record<string, unknown>;
    summary: Array<{ label: string; value: string }>;
    changes: ReviewChangeRow[];
  } | null>(null);
  const [pendingUpdateReview, setPendingUpdateReview] = useState<{
    id: number;
    nextRole: string;
    target: string;
    currentRole: string;
  } | null>(null);
  const [pendingDeleteReview, setPendingDeleteReview] = useState<AuthRoleBindingRecord | null>(null);
  const deferredSearch = useDeferredValue(search);

  const providers = settings.auth_providers.filter((item) => item.name !== "service");
  const externalProviders = providers.filter((item) => item.name !== "local");

  useEffect(() => {
    if (externalProviders.length === 0) {
      if (provider) setProvider("");
      return;
    }
    if (!provider || !externalProviders.some((item) => item.name === provider)) {
      setProvider(externalProviders[0].name);
    }
  }, [externalProviders, provider]);

  const principalsQuery = useQuery({
    queryKey: ["auth-principals", provider, deferredSearch],
    queryFn: () =>
      apiGet(
        `/api/v1/auth/principals?limit=200${provider ? `&provider=${encodeURIComponent(provider)}` : ""}${deferredSearch ? `&search=${encodeURIComponent(deferredSearch)}` : ""}`,
        authPrincipalRecordArraySchema,
      ),
    placeholderData: (previousData) => previousData,
    enabled: canManageAccess(principal),
  });
  const bindingsQuery = useQuery({
    queryKey: ["auth-bindings"],
    queryFn: () => apiGet("/api/v1/auth/bindings", authRoleBindingRecordArraySchema),
    enabled: canManageAccess(principal),
  });

  const createMutation = useMutation({
    mutationFn: async (payload: Record<string, unknown>) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "create_rbac_policy",
        status: "attempt",
        target: typeof payload.external_group === "string" ? payload.external_group : String(payload.principal_id || ""),
        details: payload,
      });
      return apiPost(
        "/api/v1/auth/bindings",
        authRoleBindingRecordSchema,
        authRoleBindingCreateRequestSchema.parse(payload),
      );
    },
    onSuccess: async (binding) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "create_rbac_policy",
        status: "success",
        target: String(binding.id),
        details: {
          provider: binding.provider,
          binding_type: binding.binding_type,
          role: binding.role,
        },
      });
      notify("success", "Role binding created. Verify RBAC Policies and have the target user or group confirm expected access.");
      setPendingCreateReview(null);
      setExternalGroup("");
      setSelectedPrincipalId("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["auth-bindings"] }),
        queryClient.invalidateQueries({ queryKey: ["auth-principals"] }),
      ]);
    },
    onError: (error, payload) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "create_rbac_policy",
        status: "failure",
        target: typeof payload?.external_group === "string" ? payload.external_group : String(payload?.principal_id || ""),
        details: {
          ...payload,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, nextRole, target }: { id: number; nextRole: string; target: string }) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "update_rbac_policy",
        status: "attempt",
        target,
        details: {
          binding_id: id,
          role: nextRole,
        },
      });
      return apiPatch(
        `/api/v1/auth/bindings/${id}`,
        authRoleBindingRecordSchema,
        authRoleBindingUpdateRequestSchema.parse({ role: nextRole }),
      );
    },
    onSuccess: async (binding, variables) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "update_rbac_policy",
        status: "success",
        target: variables.target,
        details: {
          binding_id: binding.id,
          role: binding.role,
        },
      });
      setPendingUpdateReview(null);
      notify("success", "Role binding updated. Verify the target user or group now has the expected role.");
      await queryClient.invalidateQueries({ queryKey: ["auth-bindings"] });
    },
    onError: (error, variables) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "update_rbac_policy",
        status: "failure",
        target: variables.target,
        details: {
          binding_id: variables.id,
          role: variables.nextRole,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (binding: AuthRoleBindingRecord) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "delete_rbac_policy",
        status: "attempt",
        target: String(binding.id),
        details: {
          provider: binding.provider,
          binding_type: binding.binding_type,
          role: binding.role,
        },
      });
      return apiDelete(`/api/v1/auth/bindings/${binding.id}`, deleteResponseSchema);
    },
    onSuccess: async () => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "delete_rbac_policy",
        status: "success",
        target: pendingDeleteReview ? String(pendingDeleteReview.id) : undefined,
        details: {
          provider: pendingDeleteReview?.provider || null,
          binding_type: pendingDeleteReview?.binding_type || null,
        },
      });
      setPendingDeleteReview(null);
      notify("success", "Role binding deleted. Verify the target user or group no longer has the removed access path.");
      await queryClient.invalidateQueries({ queryKey: ["auth-bindings"] });
    },
    onError: (error, binding) => {
      logOperatorAction({
        surface: "configuration.rbac",
        action: "delete_rbac_policy",
        status: "failure",
        target: binding ? String(binding.id) : undefined,
        details: {
          provider: binding?.provider || null,
          binding_type: binding?.binding_type || null,
          error: getErrorMessage(error),
        },
      });
      notify("error", getErrorMessage(error));
    },
  });

  if (!canManageAccess(principal)) {
    return <PageError message="You do not have access to manage PoundCake RBAC policies." />;
  }

  if (bindingsQuery.isLoading || (principalsQuery.isLoading && !principalsQuery.data)) {
    return <PageLoading message="Loading provider status, observed principals, and RBAC policies." />;
  }

  if (principalsQuery.isError || bindingsQuery.isError || !principalsQuery.data || !bindingsQuery.data) {
    return <PageError message={getErrorMessage(principalsQuery.error || bindingsQuery.error)} />;
  }

  const principalFilter = search.trim().toLowerCase();
  const visiblePrincipals = (principalsQuery.data || []).filter((item) => {
    if (!principalFilter) {
      return true;
    }
    const haystack = [item.username, item.display_name, item.subject_id]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(principalFilter);
  });
  const hasExternalProviders = externalProviders.length > 0;
  const createDisabled =
    createMutation.isPending
    || !hasExternalProviders
    || (bindingType === "group" ? !externalGroup.trim() : !selectedPrincipalId);
  const selectedPrincipal = visiblePrincipals.find((item) => String(item.id) === selectedPrincipalId);
  const createPayload =
    bindingType === "group"
      ? {
          provider,
          binding_type: "group",
          role,
          external_group: externalGroup,
        }
      : {
          provider,
          binding_type: "user",
          role,
          principal_id: Number(selectedPrincipalId),
        };

  return (
    <div className="page-stack">
      <PageHeader
        title="RBAC Policies"
        description="Manage provider-backed RBAC policy bindings for readers, operators, and admins. External providers are enabled at deploy time; this page manages who gets access after they appear in PoundCake."
      />

      <div className="status-grid">
        {providers.map((item) => (
          <MetricCard key={item.name} title={item.label} value={titleize(item.login_mode)} tone="active">
            {describeAuthProviderModes(item)}
          </MetricCard>
        ))}
      </div>

      <div className="editor-grid">
        <Panel title="Create RBAC policy" subtitle="Bind either an observed user or an external group to a PoundCake role.">
          <div className="form-stack">
            {!hasExternalProviders ? (
              <EmptyState message="No external auth providers are enabled yet. Add Active Directory, Auth0, or Azure AD in Helm auth values, redeploy PoundCake, then create bindings here." />
            ) : null}
            <div className="grid-two">
              <FormField
                label="Provider"
                help="Providers are enabled in Helm and appear here after redeploy. The local admin account is always available for recovery, but role bindings only apply to external providers."
              >
                <select
                  disabled={!hasExternalProviders}
                  value={provider}
                  onChange={(event) => setProvider(event.target.value)}
                >
                  {externalProviders.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField
                label="Binding type"
                help="Use group bindings to pre-provision access before a user logs in. Use observed user bindings after someone has already authenticated successfully."
              >
                <select value={bindingType} onChange={(event) => setBindingType(event.target.value as "group" | "user")}>
                  <option value="group">Group</option>
                  <option value="user">Observed user</option>
                </select>
              </FormField>
            </div>
            <div className="grid-two">
              <FormField
                label="Role"
                help="Readers observe redacted status. Operators manage recipes, suppressions, runtime cadence, and non-secret adapter settings. Admins manage credentials and RBAC."
              >
                <select value={role} onChange={(event) => setRole(event.target.value as "reader" | "operator" | "admin")}>
                  <option value="reader">Reader</option>
                  <option value="operator">Operator</option>
                  <option value="admin">Admin</option>
                </select>
              </FormField>
              <FormField
                label="Principal search"
                help="Observed users appear here after a successful login through Auth0, Azure AD, or Active Directory. Search narrows the stored principal list before you choose a user binding."
              >
                <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter observed users" />
              </FormField>
            </div>

            {bindingType === "group" ? (
              <FormField
                label="External group"
                help="Enter the group name exactly as PoundCake sees it after provider normalization. For Active Directory this is usually the extracted CN; for Auth0 and Azure AD it is usually the exact group claim value."
              >
                <input
                  value={externalGroup}
                  onChange={(event) => setExternalGroup(event.target.value)}
                  placeholder="monitoring-operators"
                />
              </FormField>
            ) : (
              <FormField
                label="Observed user"
                help="Choose a user who has already logged in and been recorded by PoundCake. If the person is missing here, have them authenticate once or create a group binding instead."
              >
                <select
                  disabled={!hasExternalProviders}
                  value={selectedPrincipalId}
                  onChange={(event) => setSelectedPrincipalId(event.target.value)}
                >
                  <option value="">Choose a user</option>
                  {visiblePrincipals.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.display_name || item.username}
                    </option>
                  ))}
                </select>
              </FormField>
            )}

            <div className="form-actions">
              <button
                className="primary-button"
                disabled={createDisabled}
                type="button"
                onClick={() =>
                  setPendingCreateReview({
                    payload: createPayload,
                    changes: reviewChangeRows(
                      {},
                      {
                        provider: provider || "-",
                        binding_type: bindingType,
                        role,
                        target: bindingType === "group"
                          ? externalGroup || "-"
                          : selectedPrincipal?.display_name || selectedPrincipal?.username || "-",
                      },
                      {
                        provider: "Provider",
                        binding_type: "Binding type",
                        role: "Role",
                        target: "Target",
                      },
                    ),
                    summary: [
                      { label: "Provider", value: provider || "-" },
                      { label: "Binding type", value: bindingType },
                      { label: "Role", value: role },
                      {
                        label: "Target",
                        value: bindingType === "group"
                          ? externalGroup || "-"
                          : selectedPrincipal?.display_name || selectedPrincipal?.username || "-",
                      },
                    ],
                  })
                }
              >
                {createMutation.isPending ? "Saving..." : "Create policy"}
              </button>
            </div>
          </div>
        </Panel>

        <HelpRail
          title="RBAC help"
          items={[
            {
              label: "operator role",
              description: "Operators author recipes, manage suppressions, and tune safe runtime cadence and limits.",
            },
            {
              label: "admin role",
              description: "Admins manage RBAC, adapter credentials, ingredient template writes, and scheduled task payload definitions.",
            },
            {
              label: "service role",
              description: "Internal services own raw runtime execution detail through scoped HMAC routes.",
            },
            {
              label: "local admin",
              description: "The local bootstrap account reports the admin role and stays outside provider role bindings.",
            },
            {
              label: "Adding providers",
              description: "Auth0, Azure AD, and Active Directory are enabled through Helm auth settings and secrets, then they appear here for binding management. This page does not create provider connections by itself.",
            },
          ]}
        />
      </div>

      <Panel title="RBAC policies" subtitle="Change roles inline or remove bindings that are no longer needed.">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>Type</th>
                <th>Target</th>
                <th>Role</th>
                <th>Created by</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {bindingsQuery.data.map((binding) => (
                <tr key={binding.id}>
                  <td>{binding.provider}</td>
                  <td>{binding.binding_type}</td>
                  <td>{binding.binding_type === "group" ? binding.external_group || "-" : binding.principal?.display_name || binding.principal?.username || "-"}</td>
                  <td>
                    <select
                      value={binding.role}
                      onChange={(event) =>
                        setPendingUpdateReview({
                          id: binding.id,
                          nextRole: event.target.value,
                          currentRole: binding.role,
                          target: binding.binding_type === "group"
                            ? binding.external_group || String(binding.id)
                            : binding.principal?.display_name || binding.principal?.username || String(binding.id),
                        })
                      }
                    >
                      <option value="reader">Reader</option>
                      <option value="operator">Operator</option>
                      <option value="admin">Admin</option>
                    </select>
                  </td>
                  <td>{binding.created_by || "-"}</td>
                  <td>{formatDate(binding.updated_at)}</td>
                  <td className="action-cell">
                    <button
                      className="danger-button"
                      disabled={deleteMutation.isPending}
                      type="button"
                      onClick={() => setPendingDeleteReview(binding)}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      <Panel title="Observed principals" subtitle="Users appear here after a successful external-provider login.">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Provider</th>
                <th>User</th>
                <th>Groups</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {principalsQuery.data.map((item) => (
                <tr key={item.id}>
                  <td>{item.provider}</td>
                  <td>{item.display_name || item.username}</td>
                  <td>{item.groups.length ? item.groups.join(", ") : "-"}</td>
                  <td>{formatDate(item.last_seen_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      {pendingCreateReview ? (
        <ReviewChangesDialog
          changes={pendingCreateReview.changes}
          confirmLabel="Create policy"
          impact="This RBAC binding affects future authorization checks as soon as the change is stored."
          isPending={createMutation.isPending}
          onCancel={() => setPendingCreateReview(null)}
          onConfirm={() => createMutation.mutate(pendingCreateReview.payload)}
          pendingLabel="Saving..."
          summary={pendingCreateReview.summary}
          title="Review RBAC policy creation"
          verificationHint="Check RBAC Policies after save and have the target principal validate their access."
        />
      ) : null}
      {pendingUpdateReview ? (
        <ReviewChangesDialog
          changes={reviewChangeRows(
            { role: pendingUpdateReview.currentRole },
            { role: pendingUpdateReview.nextRole },
            { role: "Role" },
          )}
          confirmLabel="Update policy"
          impact="Changing the bound role affects the target principal's available actions immediately."
          isPending={updateMutation.isPending}
          onCancel={() => setPendingUpdateReview(null)}
          onConfirm={() => updateMutation.mutate(pendingUpdateReview)}
          pendingLabel="Saving..."
          summary={[
            { label: "Binding", value: pendingUpdateReview.target },
            { label: "New role", value: pendingUpdateReview.nextRole },
          ]}
          title="Review RBAC role change"
          verificationHint="Confirm the target principal now lands in the expected role after their next request."
        />
      ) : null}
      {pendingDeleteReview ? (
        <ReviewChangesDialog
          confirmLabel="Delete policy"
          consequence="Deleting this RBAC policy removes one access path for the bound user or group."
          impact="The removed access path stops applying immediately after delete."
          isPending={deleteMutation.isPending}
          onCancel={() => setPendingDeleteReview(null)}
          onConfirm={() => deleteMutation.mutate(pendingDeleteReview)}
          pendingLabel="Deleting..."
          requireText="delete"
          summary={[
            { label: "Provider", value: pendingDeleteReview.provider },
            { label: "Binding type", value: pendingDeleteReview.binding_type },
            {
              label: "Target",
              value: pendingDeleteReview.binding_type === "group"
                ? pendingDeleteReview.external_group || "-"
                : pendingDeleteReview.principal?.display_name || pendingDeleteReview.principal?.username || "-",
            },
            { label: "Role", value: pendingDeleteReview.role },
          ]}
          title="Review RBAC policy deletion"
          verificationHint="Check RBAC Policies after delete and confirm the target principal can no longer use the removed access path."
        />
      ) : null}
    </div>
  );
}

function NavGroup({
  title,
  items,
}: {
  title: string;
  items: Array<{ to: string; label: string }>;
}) {
  return (
    <div className="nav-group">
      <div className="nav-group-title">{title}</div>
      <div className="nav-group-links">
        {items.map((item) => (
          <NavLink
            className={({ isActive }) => `nav-link ${isActive ? "active" : ""}`}
            key={item.to}
            to={item.to}
          >
            {item.label}
          </NavLink>
        ))}
      </div>
    </div>
  );
}

function PageHeader({ title, description }: { title: string; description: string }) {
  return (
    <section className="page-header">
      <div className="eyebrow">PoundCake workspace</div>
      <h3>{title}</h3>
      <p>{description}</p>
    </section>
  );
}

function DangerConfirmButton({
  title,
  label,
  dangerMessage,
  disabled,
  isPending,
  onConfirm,
}: {
  title: string;
  label: string;
  dangerMessage: string;
  disabled: boolean;
  isPending: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const confirmed = confirmation.trim().toLowerCase() === "yes";

  function closeDialog() {
    setOpen(false);
    setConfirmation("");
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || isPending) {
      return;
    }
    closeDialog();
    onConfirm();
  }

  return (
    <>
      <button className="danger-button" disabled={disabled} type="button" onClick={() => setOpen(true)}>
        {isPending ? "Working..." : label}
      </button>
      {open ? (
        <div aria-modal="true" className="dialog-backdrop" role="dialog">
          <div className="dialog-card">
            <div className="panel-head">
              <div>
                <h4>{title}</h4>
                <p className="danger-note">{dangerMessage}</p>
              </div>
            </div>
            <form className="form-stack" onSubmit={handleSubmit}>
              <div className="helper-card">
                <strong>Danger zone</strong>
                <p>Type "yes" to continue.</p>
              </div>
              <input
                autoFocus
                className="dialog-input"
                onChange={(event) => setConfirmation(event.target.value)}
                placeholder="yes"
                value={confirmation}
              />
              <div className="form-actions">
                <button className="ghost-button" type="button" onClick={closeDialog}>
                  Cancel
                </button>
                <button className="danger-button" disabled={!confirmed || isPending} type="submit">
                  {isPending ? "Working..." : label}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </>
  );
}

function ReviewChangesDialog({
  title,
  summary,
  changes,
  impact,
  immediateChanges,
  consequence,
  verificationHint,
  verifyChecks,
  confirmLabel,
  pendingLabel,
  isPending,
  requireText,
  onCancel,
  onConfirm,
}: {
  title: string;
  summary: Array<{ label: string; value: string }>;
  changes?: Array<{ label: string; before: string; after: string }>;
  impact: string;
  immediateChanges?: string[];
  consequence?: string;
  verificationHint?: string;
  verifyChecks?: string[];
  confirmLabel: string;
  pendingLabel?: string;
  isPending: boolean;
  requireText?: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [confirmation, setConfirmation] = useState("");
  const requiresTypedConfirmation = Boolean(requireText);
  const canConfirm = !requiresTypedConfirmation || confirmation.trim().toLowerCase() === requireText?.toLowerCase();

  return (
    <div aria-modal="true" className="dialog-backdrop" role="dialog">
      <div className="dialog-card">
        <div className="panel-head">
          <div>
            <h4>{title}</h4>
            <p>{impact}</p>
          </div>
        </div>
        <div className="detail-list">
          {summary.map((item) => (
            <div className="detail-row" key={item.label}>
              <span>{item.label}</span>
              <strong>{item.value}</strong>
            </div>
          ))}
        </div>
        {changes?.length ? (
          <div className="review-diff-list">
            <div className="review-diff-header">
              <strong>Before / after</strong>
              <span>{changes.length} changed field{changes.length === 1 ? "" : "s"}</span>
            </div>
            {changes.map((item) => (
              <div className="review-diff-row" key={item.label}>
                <strong>{item.label}</strong>
                <div className="review-diff-values">
                  <div>
                    <span>Before</span>
                    <p>{item.before}</p>
                  </div>
                  <div>
                    <span>After</span>
                    <p>{item.after}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {consequence ? (
          <div className="helper-card">
            <strong>Before you continue</strong>
            <p>{consequence}</p>
          </div>
        ) : null}
        {immediateChanges?.length ? (
          <div className="helper-card">
            <strong>What changes immediately</strong>
            <div className="review-checklist">
              {immediateChanges.map((item) => (
                <p key={item}>{item}</p>
              ))}
            </div>
          </div>
        ) : null}
        {verificationHint ? (
          <div className="helper-card">
            <strong>Verify after save</strong>
            <p>{verificationHint}</p>
            {verifyChecks?.length ? (
              <div className="review-checklist">
                {verifyChecks.map((item) => (
                  <p key={item}>{item}</p>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        {requiresTypedConfirmation ? (
          <FormField label={`Type "${requireText}" to continue`}>
            <input
              autoFocus
              className="dialog-input"
              onChange={(event) => setConfirmation(event.target.value)}
              placeholder={requireText}
              value={confirmation}
            />
          </FormField>
        ) : null}
        <div className="form-actions">
          <button className="ghost-button" disabled={isPending} type="button" onClick={onCancel}>
            Cancel
          </button>
          <button
            className="primary-button"
            disabled={isPending || !canConfirm}
            type="button"
            onClick={onConfirm}
          >
            {isPending ? pendingLabel || "Saving..." : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function HelpRail({
  title,
  items,
}: {
  title: string;
  items: Array<{ label: string; description: string }>;
}) {
  return (
    <aside className="help-rail">
      <div className="eyebrow">Page guide</div>
      <h4>{title}</h4>
      <div className="help-list">
        {items.map((item) => (
          <div className="help-item" key={item.label}>
            <strong>{item.label}</strong>
            <p>{item.description}</p>
          </div>
        ))}
      </div>
    </aside>
  );
}

function Panel({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="panel-card">
      <div className="panel-head">
        <div>
          <h4>{title}</h4>
          {subtitle ? <p>{subtitle}</p> : null}
        </div>
        {actions ? <div>{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

function MetricCard({
  title,
  value,
  tone,
  children,
}: {
  title: string;
  value: string;
  tone: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={`metric-card tone-${statusTone(tone)}`}>
      <span>{title}</span>
      <strong>{value}</strong>
      <p>{children}</p>
    </div>
  );
}

function MetricPill({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric-pill">
      <span>{label}</span>
      <strong>{titleize(value)}</strong>
    </div>
  );
}

function StatusListItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="status-list-item">
      <span>{label}</span>
      <strong>{titleize(value)}</strong>
    </div>
  );
}

function formatPluginTier(value: ServicePluginSummaryRecord["plugin_tier"]): string {
  return value === "supported" ? "Supported" : "Community";
}

function scheduledTaskStateLabel(task: ScheduledTaskStatusRecord) {
  if (!task.is_enabled || task.status === "disabled") {
    return "paused";
  }
  if (task.status === "idle") {
    return "waiting for next run";
  }
  return titleize(task.status);
}

function isOperatorRunnableScheduledTask(task: ScheduledTaskStatusRecord) {
  return Boolean(
    task.source === "plugin_manifest" &&
      task.is_enabled &&
      (task.status === "idle" || task.status === "queued") &&
      (task.task_type === "plugin_health_check" || task.task_type === "service_execution") &&
      task.service_type &&
      task.service_exec,
  );
}

function scheduledTaskRunActionLabel(task: ScheduledTaskStatusRecord) {
  return task.run_now_label || "Run task";
}

function scheduledTaskRunBlockedMessage({
  adapterConfigDirty,
  canUseSavedAdapterState,
  pluginEnabled,
  task,
  taskConfigDirty,
}: {
  adapterConfigDirty: boolean;
  canUseSavedAdapterState: boolean;
  pluginEnabled: boolean;
  task: ScheduledTaskStatusRecord;
  taskConfigDirty: boolean;
}) {
  const label = scheduledTaskRunActionLabel(task);
  if (taskConfigDirty) {
    return "Save scheduled task changes before running this task.";
  }
  if (adapterConfigDirty || !canUseSavedAdapterState) {
    return "Save adapter connection changes before running this task.";
  }
  if (!pluginEnabled) {
    return "Enable the adapter before running this task.";
  }
  if (task.source !== "plugin_manifest") {
    return `${label} is only available for plugin-advertised scheduled tasks.`;
  }
  if (!task.is_enabled || task.status === "disabled") {
    return `${label} is paused. Enable the scheduled task before running it.`;
  }
  if (task.status === "queued") {
    return "";
  }
  if (task.status !== "idle") {
    return `${label} is already ${scheduledTaskStateLabel(task)}.`;
  }
  if (
    (task.task_type !== "plugin_health_check" && task.task_type !== "service_execution") ||
    !task.service_type ||
    !task.service_exec
  ) {
    return `${label} is not available for this scheduled task.`;
  }
  return "";
}

function StatusBadge({
  children,
  status,
}: {
  children: React.ReactNode;
  status?: string | null;
}) {
  return <span className={`status-badge tone-${statusTone(status)}`}>{children}</span>;
}

function FormField({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="form-field">
      <span className="field-label">
        {label}
        {help ? <HelpBubble help={help} label={label} /> : null}
      </span>
      {children}
    </label>
  );
}

function HelpBubble({ label, help }: { label: string; help: string }) {
  const [open, setOpen] = useState(false);
  const tooltipId = useId();

  function handleBlur(event: FocusEvent<HTMLSpanElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setOpen(false);
    }
  }

  return (
    <span
      className="help-bubble"
      onBlur={handleBlur}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        aria-describedby={open ? tooltipId : undefined}
        aria-expanded={open}
        aria-label={`Help for ${label}`}
        className="help-dot"
        onClick={() => setOpen((current) => !current)}
        onFocus={() => setOpen(true)}
        type="button"
      >
        ?
      </button>
      <span className={`help-popover ${open ? "open" : ""}`} id={tooltipId} role="tooltip">
        {help}
      </span>
    </span>
  );
}

function FieldError({ message }: { message?: string }) {
  return message ? <span className="field-error">{message}</span> : null;
}

function KeyValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="kv-item">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function DetailList({ children, compact = false }: { children: ReactNode; compact?: boolean }) {
  return <div className={`detail-list ${compact ? "compact" : ""}`}>{children}</div>;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="detail-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return <div className="empty-state">{message}</div>;
}

function PageLoading({ message }: { message: string }) {
  return <div className="loading-card">{message}</div>;
}

function PageError({ message, compact = false }: { message: string; compact?: boolean }) {
  return <div className={`error-card ${compact ? "compact" : ""}`}>{message}</div>;
}

function FullscreenState({
  title,
  message,
  tone = "neutral",
}: {
  title: string;
  message: string;
  tone?: "neutral" | "error";
}) {
  return (
    <div className="fullscreen-state">
      <div className={`fullscreen-card ${tone}`}>
        <div className="eyebrow">PoundCake</div>
        <h1>{title}</h1>
        <p>{message}</p>
      </div>
    </div>
  );
}

function useSettings() {
  const settings = useContext(SettingsContext);
  if (!settings) {
    throw new Error("Settings context is missing");
  }
  return settings;
}

function usePrincipal() {
  const principal = useContext(PrincipalContext);
  if (!principal) {
    throw new Error("Principal context is missing");
  }
  return principal;
}

function useServicePlugins() {
  return useContext(ServicePluginsContext);
}

function useToast() {
  return useContext(ToastContext);
}

function summarizePluginHealth(plugins: ServicePluginSummaryRecord[]) {
  const ready = plugins.filter((plugin) => plugin.health_status === "healthy").length;
  const initializing = plugins.filter((plugin) => plugin.health_status === "initializing").length;
  return {
    ready,
    initializing,
    notReady: plugins.length - ready,
  };
}

function hasRole(
  principal: AuthMeRecord,
  role: "reader" | "operator" | "admin",
) {
  if (principal.role === "service") {
    return false;
  }
  const order = {
    reader: 0,
    operator: 1,
    admin: 2,
  } as const;
  return order[principal.role] >= order[role];
}

function rbacRoleLabel(principal: AuthMeRecord) {
  return titleize(principal.role);
}

function canManageSuppressions(principal: AuthMeRecord) {
  return hasRole(principal, "operator");
}

function canManageWorkflows(principal: AuthMeRecord) {
  return hasRole(principal, "operator");
}

function canManageGlobalCommunications(principal: AuthMeRecord) {
  return hasRole(principal, "admin");
}

function canManageAccess(principal: AuthMeRecord) {
  return hasRole(principal, "admin");
}

function getRouteName(pathname: string): string {
  if (pathname.startsWith("/incidents") || pathname.startsWith("/orders")) return "Incidents";
  if (pathname.startsWith("/communications") || pathname.startsWith("/communication-routes")) return "Communications";
  if (pathname.startsWith("/suppressions")) return "Suppressions";
  if (pathname.startsWith("/operator-audit")) return "Operator Audit";
  if (pathname.startsWith("/execution-activity")) return "Work Execution Activity";
  if (pathname.startsWith("/system-activity")) return "System Activity";
  if (pathname.startsWith("/config/alert-rules") || pathname.startsWith("/config/alerts")) return "Alert Rules";
  if (pathname.startsWith("/config/plugins")) return "Plugins";
  if (pathname.startsWith("/config/communications") || pathname.startsWith("/config/communication-policy")) return "Global Communications";
  if (pathname.startsWith("/config/workflows") || pathname.startsWith("/config/recipes")) return "Workflows";
  if (pathname.startsWith("/config/actions") || pathname.startsWith("/config/ingredient-templates")) return "Actions";
  if (pathname.startsWith("/config/access")) return "RBAC";
  return "Overview";
}

function RedirectPreserveQuery({ to }: { to: string }) {
  const [searchParams] = useSearchParams();
  const suffix = searchParams.toString();
  return <Navigate to={suffix ? `${to}?${suffix}` : to} replace />;
}

function RedirectIncidentFromOrder() {
  const { orderId } = useParams();
  const [searchParams] = useSearchParams();
  const suffix = searchParams.toString();
  const target = orderId ? `/incidents/${orderId}` : "/incidents";
  return <Navigate to={suffix ? `${target}?${suffix}` : target} replace />;
}

function isTicketingChannel(channel: string): boolean {
  return TICKETING_CHANNELS.has(channel);
}

function RouteKindBadge({ routeKind }: { routeKind: string }) {
  const isTicketing = routeKind === "ticketing";
  return (
    <span className={`status-badge tone-${isTicketing ? "good" : "neutral"}`}>
      {isTicketing ? "Ticketing" : "Notification"}
    </span>
  );
}

function asUnknownRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

function textFromUnknown(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value.trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function firstRecordText(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = textFromUnknown(record[key]);
    if (value) {
      return value;
    }
  }
  return "";
}

function scopedResource(namespace: string, resource: string): string {
  if (!resource) {
    return "";
  }
  if (!namespace || resource.includes("/")) {
    return resource;
  }
  return `${namespace}/${resource}`;
}

function incidentSummary(order: IncidentTimelineOrderRecord): string {
  const annotations = asUnknownRecord(order.annotations);
  return firstRecordText(annotations, ["summary", "headline"]) || order.alert_group_name;
}

function incidentDescription(order: IncidentTimelineOrderRecord): string {
  const annotations = asUnknownRecord(order.annotations);
  return firstRecordText(annotations, ["description", "impact", "message"]);
}

function incidentPrimaryResource(order: IncidentTimelineOrderRecord): string {
  const labels = asUnknownRecord(order.labels);
  const namespace = firstRecordText(labels, ["namespace", "kubernetes_namespace"]);
  const namespacedResource = firstRecordText(labels, [
    "horizontalpodautoscaler",
    "hpa",
    "deployment",
    "statefulset",
    "daemonset",
    "replicaset",
    "workload",
    "pod",
    "persistentvolumeclaim",
    "service",
    "job_name",
    "cronjob",
  ]);
  if (namespacedResource) {
    return scopedResource(namespace, namespacedResource);
  }
  return firstRecordText(labels, [
    "affected_node",
    "k8s_node_name",
    "node_hostname",
    "node",
    "host_name",
    "hostname",
    "instance",
  ]) || order.instance || "No resource";
}

function incidentScopeFields(order: IncidentTimelineOrderRecord): Array<{ label: string; value: string }> {
  const labels = asUnknownRecord(order.labels);
  const fields: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: string) => {
    if (!value || fields.some((field) => field.label === label)) {
      return;
    }
    fields.push({ label, value });
  };

  const resource = incidentPrimaryResource(order);
  add("Resource", resource === "No resource" ? "" : resource);
  add("Namespace", firstRecordText(labels, ["namespace", "kubernetes_namespace"]));
  add("Horizontal Pod Autoscaler", firstRecordText(labels, ["horizontalpodautoscaler", "hpa"]));
  add("Workload", firstRecordText(labels, ["workload", "deployment", "statefulset", "daemonset", "replicaset", "job_name", "cronjob"]));
  add("Pod", firstRecordText(labels, ["pod", "pod_name", "kubernetes_pod_name"]));
  add("Container", firstRecordText(labels, ["container", "container_name"]));
  add("Node", firstRecordText(labels, ["affected_node", "k8s_node_name", "node_hostname", "node", "host_name", "hostname"]));
  add("Instance", order.instance || firstRecordText(labels, ["instance"]));
  add("Service", firstRecordText(labels, ["service"]));
  add("Job", firstRecordText(labels, ["job"]));
  add("Endpoint", firstRecordText(labels, ["endpoint"]));
  add("Cluster", firstRecordText(labels, ["cluster"]));
  add("Alert rule", firstRecordText(labels, ["alertname"]) || order.alert_group_name);
  add("Fingerprint", order.fingerprint_when_active || order.fingerprint);
  return fields;
}

function usefulHttpUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : "";
}

function incidentLinks(order: IncidentTimelineOrderRecord): Array<{ label: string; url: string }> {
  const annotations = asUnknownRecord(order.annotations);
  const rawData = asUnknownRecord(order.raw_data);
  const links: Array<{ label: string; url: string }> = [];
  const add = (label: string, value: string) => {
    const url = usefulHttpUrl(value);
    if (!url || links.some((link) => link.url === url)) {
      return;
    }
    links.push({ label, url });
  };

  add("Source", firstRecordText(rawData, ["generatorURL", "generator_url", "externalURL"]));
  add("Runbook", firstRecordText(annotations, ["runbook_url"]));
  add("Dashboard", firstRecordText(annotations, ["dashboard_url"]));
  add("Playbook", firstRecordText(annotations, ["playbook_url"]));
  add("Investigation", firstRecordText(annotations, ["investigation_url"]));
  return links;
}

function incidentVisibleLabelEntries(order: IncidentTimelineOrderRecord): Array<{ key: string; value: string }> {
  const labels = asUnknownRecord(order.labels);
  const entries: Array<{ key: string; value: string }> = [];
  for (const key of INCIDENT_VISIBLE_LABEL_KEYS) {
    const value = textFromUnknown(labels[key]);
    if (value && !entries.some((entry) => entry.key === key)) {
      entries.push({ key, value });
    }
  }
  return entries;
}

function useCommunicationProviderDetails() {
  const principal = usePrincipal();
  const canViewProviderDetails = hasRole(principal, "admin");
  const query = useQuery({
    queryKey: ["communication-provider-details", principal.provider, principal.principal_id, principal.username],
    enabled: canViewProviderDetails,
    queryFn: () =>
      apiGet("/api/v1/communications/activity?limit=200", communicationActivityRecordArraySchema),
    select: (rows) => new Map(rows.map((row) => [row.communication_id, row])),
  });
  return canViewProviderDetails ? query.data : undefined;
}

function CommunicationProviderDetail({ detail }: { detail?: CommunicationActivityRecord }) {
  if (!detail) {
    return null;
  }
  const fields = [
    { label: "Ticket ID", value: detail.ticket_id },
    { label: "Provider reference", value: detail.provider_reference_id },
    { label: "Operation ID", value: detail.operation_id },
    { label: "Last delivery error", value: detail.last_error },
  ];
  return fields.map(({ label, value }) => value ? <KeyValue key={label} label={label} value={value} /> : null);
}

function CommunicationRouteSection({
  title,
  subtitle,
  routes,
  providerDetails,
  highlightedCommunicationId,
  emptyMessage,
}: {
  title: string;
  subtitle: string;
  routes: CommunicationActivityStatusRecord[];
  providerDetails?: Map<string, CommunicationActivityRecord>;
  highlightedCommunicationId?: string;
  emptyMessage: string;
}) {
  return (
    <div className="route-section">
      <div className="section-heading">
        <h4>{title}</h4>
        <p>{subtitle}</p>
      </div>
      {routes.length ? (
        <div className="route-grid">
          {routes.map((route) => (
            <div
              className={`route-card ${
                highlightedCommunicationId === String(route.communication_id) ? "highlighted" : ""
              }`}
              key={route.communication_id}
            >
              <div className="route-card-head">
                <div className="route-card-labels">
                  <strong>{titleize(route.channel)}</strong>
                  <RouteKindBadge routeKind={isTicketingChannel(route.channel) ? "ticketing" : "notification"} />
                </div>
                <StatusBadge status={route.remote_state || route.lifecycle_state}>
                  {route.remote_state || route.lifecycle_state}
                </StatusBadge>
              </div>
              <KeyValue label="Destination" value={route.destination || route.channel} />
              <KeyValue label="Last update" value={formatLongDate(route.updated_at)} />
              <CommunicationProviderDetail detail={providerDetails?.get(route.communication_id)} />
            </div>
          ))}
        </div>
      ) : (
        <EmptyState message={emptyMessage} />
      )}
    </div>
  );
}

function isLoginPath(pathname: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return normalized === "/login";
}

function getLoginNextTarget(searchParams: URLSearchParams): string {
  const raw = searchParams.get("next");
  if (!raw || !raw.startsWith("/")) {
    return "/overview";
  }
  if (raw === "/login" || raw.startsWith("/login?")) {
    return "/overview";
  }
  return raw;
}

function isTimelineEventHighlighted(
  event: IncidentTimelineEvent,
  highlightedCommunicationId?: string,
  highlightedDishId?: string,
): boolean {
  if (highlightedDishId && event.correlation_ids.dish_id === highlightedDishId) {
    return true;
  }
  if (
    highlightedCommunicationId
    && (event.correlation_ids.bakery_operation_id === highlightedCommunicationId
      || event.correlation_ids.bakery_ticket_id === highlightedCommunicationId)
  ) {
    return true;
  }
  return false;
}

function getErrorMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return "Something went wrong.";
}

function reviewValue(value: unknown): string {
  if (value === null || value === undefined || value === "") {
    return "-";
  }
  if (typeof value === "boolean") {
    return value ? "Yes" : "No";
  }
  if (typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.length ? value.map((item) => reviewValue(item)).join(", ") : "-";
  }
  if (typeof value === "object") {
    return compactJson(value);
  }
  return String(value);
}

type ReviewChangeRow = {
  label: string;
  before: string;
  after: string;
};

function reviewChangeRows(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
  labels: Record<string, string> = {},
): ReviewChangeRow[] {
  const keys = Array.from(new Set([...Object.keys(current), ...Object.keys(next)]));
  return keys
    .filter((key) => JSON.stringify(current[key] ?? null) !== JSON.stringify(next[key] ?? null))
    .map((key) => ({
      label: labels[key] || titleize(key.replace(/_/g, " ")),
      before: reviewValue(current[key]),
      after: reviewValue(next[key]),
    }));
}

function changedConfigFieldCount(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
): number {
  const keys = new Set([...Object.keys(current), ...Object.keys(next)]);
  let count = 0;
  for (const key of keys) {
    if (JSON.stringify(current[key] ?? null) !== JSON.stringify(next[key] ?? null)) {
      count += 1;
    }
  }
  return count;
}

function logOperatorAction(payload: UIOperatorActionRequest): void {
  void apiPost(
    "/api/v1/ui/operator-actions",
    uiOperatorActionResponseSchema,
    uiOperatorActionRequestSchema.parse(payload),
  ).catch(() => undefined);
}

function isGatewayTimeoutError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 504;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function formatRepoSyncMessage(result: RepoSyncResponse): string {
  let message = result.message;
  if (result.warnings?.length) {
    message = `${message} ${result.warnings.join(" ")}`;
  }
  if (result.pull_request?.url) {
    return `${message} Pull request created.`;
  }
  if (result.branch) {
    return `${message} Branch ${result.branch} created.`;
  }
  return message;
}

function describeAuthProviderModes(provider: AuthProviderRecord): string {
  if (provider.password_login) {
    return "Password login enabled.";
  }
  if (provider.browser_login && provider.device_login) {
    return "Browser login and CLI device login enabled.";
  }
  if (provider.browser_login) {
    return "Browser login enabled.";
  }
  if (provider.device_login) {
    return "CLI device login enabled.";
  }
  return "Provider available.";
}

function parseJsonObject(value?: string, label?: string): Record<string, unknown> | undefined {
  if (!value || !value.trim()) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") {
      throw new Error();
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(`${label || "JSON"} must be a valid object.`);
  }
}

function parseOptionalJson(value?: string, label?: string): Record<string, unknown> | undefined {
  if (!value || !value.trim()) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) || typeof parsed !== "object" || parsed === null) {
      throw new Error();
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new Error(`${label || "JSON"} must be a valid object.`);
  }
}

function normalizeProviderConfigForForm(
  executionTarget: string,
  providerConfig: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const config = { ...(providerConfig || {}) };
  if (executionTarget === "github") {
    if (Array.isArray(config.labels)) {
      config.labels = config.labels.join(", ");
    }
    if (Array.isArray(config.assignees)) {
      config.assignees = config.assignees.join(", ");
    }
  }
  return config;
}

function emptyCommunicationRoute(executionTarget = "") {
  return {
    id: crypto.randomUUID(),
    label: "",
    execution_target: executionTarget,
    destination_target: "",
    provider_config: {},
    enabled: true,
    position: 1,
  };
}

function communicationTargetsFromPolicy(
  policy: Pick<CommunicationPolicyRecord, "routes"> & Partial<Pick<CommunicationPolicyRecord, "available_routes">>,
  currentRoutes: Array<{ execution_target?: string }> = [],
): string[] {
  const targets = [
    ...(policy.available_routes || []),
    ...(policy.routes || []),
    ...currentRoutes,
  ]
    .map((route) => route.execution_target)
    .filter((target): target is string => Boolean(target && target.trim()));
  return Array.from(new Set(targets)).sort((left, right) => left.localeCompare(right));
}

function providerConfigSummary(
  executionTarget: string,
  providerConfig: Record<string, unknown> | undefined,
): string {
  const config = providerConfig || {};
  const pairs = Object.entries(config)
    .filter(([, value]) => value !== null && value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(",") : String(value)}`);
  if (!pairs.length) {
    return executionTarget === "teams" || executionTarget === "discord"
      ? "No provider config required"
      : "No provider config set";
  }
  return pairs.join(" | ");
}

function CommunicationRouteProviderConfigFields({
  form,
  basePath,
  executionTarget,
}: {
  form: ReturnType<typeof useForm<any>>;
  basePath: string;
  executionTarget: string;
}) {
  const register = (suffix: string) => form.register(`${basePath}.provider_config.${suffix}` as any);

  if (executionTarget === "rackspace_core") {
    return (
      <div className="grid-two">
        <FormField label="Account number" help="Required Rackspace Core account number for this route.">
          <input {...register("account_number")} placeholder="1234567" />
        </FormField>
        <FormField label="Queue" help="Optional Core queue. Bakery defaults still apply when this is blank.">
          <input {...register("queue")} placeholder="Example Support" />
        </FormField>
        <FormField label="Subcategory" help="Optional Core subcategory. Bakery defaults still apply when this is blank.">
          <input {...register("subcategory")} placeholder="Monitoring" />
        </FormField>
        <FormField label="Source" help="Optional Core source label such as Automation.">
          <input {...register("source")} placeholder="Automation" />
        </FormField>
      </div>
    );
  }

  if (executionTarget === "servicenow") {
    return (
      <div className="grid-two">
        <FormField label="Urgency" help="Optional ServiceNow urgency value.">
          <input {...register("urgency")} placeholder="3" />
        </FormField>
        <FormField label="Impact" help="Optional ServiceNow impact value.">
          <input {...register("impact")} placeholder="3" />
        </FormField>
      </div>
    );
  }

  if (executionTarget === "jira") {
    return (
      <div className="grid-two">
        <FormField label="Project key" help="Required Jira project key for this route.">
          <input {...register("project_key")} placeholder="OPS" />
        </FormField>
        <FormField label="Issue type" help="Optional Jira issue type.">
          <input {...register("issue_type")} placeholder="Task" />
        </FormField>
      </div>
    );
  }

  if (executionTarget === "github") {
    return (
      <div className="grid-two">
        <FormField label="Owner" help="Required GitHub org or user name.">
          <input {...register("owner")} placeholder="rackerlabs" />
        </FormField>
        <FormField label="Repo" help="Required GitHub repository name.">
          <input {...register("repo")} placeholder="poundcake" />
        </FormField>
        <FormField label="Labels" help="Optional comma-separated GitHub labels.">
          <input {...register("labels")} placeholder="alert, monitoring" />
        </FormField>
        <FormField label="Assignees" help="Optional comma-separated GitHub assignees.">
          <input {...register("assignees")} placeholder="octocat" />
        </FormField>
      </div>
    );
  }

  if (executionTarget === "pagerduty") {
    return (
      <div className="grid-two">
        <FormField label="Service ID" help="Required PagerDuty service id.">
          <input {...register("service_id")} placeholder="PXXXXXX" />
        </FormField>
        <FormField label="From email" help="Required PagerDuty sender email.">
          <input {...register("from_email")} placeholder="alerts@example.com" />
        </FormField>
        <FormField label="Urgency" help="Optional PagerDuty urgency override.">
          <input {...register("urgency")} placeholder="high" />
        </FormField>
      </div>
    );
  }

  return (
    <div className="helper-card">
      <strong>Provider config</strong>
      <p>This provider does not require extra route configuration.</p>
    </div>
  );
}

function moveField(
  fieldArray: ReturnType<typeof useFieldArray<WorkflowFormInput, "recipe_ingredients">>,
  index: number,
  direction: number,
) {
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= fieldArray.fields.length) {
    return;
  }
  fieldArray.move(index, nextIndex);
}

function OperationField({
  action,
  form,
  index,
}: {
  action: IngredientRecord | undefined;
  form: WorkflowForm;
  index: number;
}) {
  const operations = getAllowedOperations(action);
  if (operations.length <= 1) {
    return null;
  }
  return (
    <FormField label="Operation" help="The adapter operation this ingredient template will perform.">
      <select {...form.register(`recipe_ingredients.${index}.operation` as const)}>
        {operations.map((operation) => (
          <option key={operation} value={operation}>
            {operationLabel(action, operation)}
          </option>
        ))}
      </select>
    </FormField>
  );
}

function ServicePayloadFields({
  action,
  form,
  index,
}: {
  action: IngredientRecord | undefined;
  form: WorkflowForm;
  index: number;
}) {
  const operation = form.watch(`recipe_ingredients.${index}.operation` as const);
  const payloadSchema = operationPayloadSchema(action, String(operation || "")) || action?.payload_schema;
  const properties = schemaProperties(payloadSchema);
  const keys = Object.keys(properties);
  if (!action || keys.length === 0) {
    return null;
  }
  return (
    <div className="grid-two">
      {keys.map((key) => {
        const property = properties[key];
        const fieldPath = `recipe_ingredients.${index}.service_payload_values.${key}` as const;
        const label = titleize(key.replace(/_/g, " "));
        if (property.type === "boolean") {
          return (
            <FormField key={key} label={label} help="Boolean payload value from this ingredient template.">
              <label className="toggle-row">
                <input type="checkbox" {...form.register(fieldPath)} />
                <span>Enabled</span>
              </label>
            </FormField>
          );
        }
        if (property.type === "object" || property.type === "array") {
          const watchedValue = form.watch(fieldPath);
          return (
            <FormField key={key} label={label} help="JSON payload value from this ingredient template.">
              <textarea
                value={
                  typeof watchedValue === "string"
                    ? watchedValue
                    : compactJson((watchedValue || {}) as Record<string, unknown>)
                }
                onChange={(event) => {
                  form.setValue(fieldPath, event.target.value);
                }}
                onBlur={(event) => {
                  try {
                    form.setValue(
                      fieldPath,
                      parseOptionalJson(event.target.value, `${label} JSON`) || {},
                    );
                  } catch {
                    form.setValue(fieldPath, event.target.value);
                  }
                }}
                rows={3}
              />
            </FormField>
          );
        }
        return (
          <FormField key={key} label={label} help="Payload value from this ingredient template.">
            <input
              type={property.type === "number" || property.type === "integer" ? "number" : "text"}
              {...form.register(fieldPath, {
                valueAsNumber: property.type === "number" || property.type === "integer",
              })}
            />
          </FormField>
        );
      })}
    </div>
  );
}

function moveCommunicationRoute(
  fieldArray: {
    fields: Array<{ id: string }>;
    move: (from: number, to: number) => void;
  },
  index: number,
  direction: number,
) {
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= fieldArray.fields.length) {
    return;
  }
  fieldArray.move(index, nextIndex);
}

function resetWorkflowForm(
  form: WorkflowForm,
  steps: ReturnType<typeof useFieldArray<WorkflowFormInput, "recipe_ingredients">>,
  communicationRoutes: ReturnType<typeof useFieldArray<WorkflowFormInput, "communications_routes">>,
  globalCommunicationsConfigured: boolean,
) {
  form.reset({
    name: "",
    description: "",
    enabled: true,
    clear_timeout_sec: "",
    direct_execution_enabled: false,
    direct_execution_schema_json: compactJson(EMPTY_DIRECT_INPUT_SCHEMA),
    edit_step_payload_as_json: false,
    communications_mode: globalCommunicationsConfigured ? "inherit" : "local",
    communications_routes: [],
    recipe_ingredients: [],
  });
  steps.replace([
    {
      ingredient_id: 0,
      step_order: 1,
      on_success: "continue",
      run_phase: "both",
      run_condition: "always",
      parallel_group: 0,
      depth: 0,
      operation: "",
      service_payload_values: {},
      execution_parameters_override_text: "",
    },
  ]);
  communicationRoutes.replace([]);
}



function describeWorkflowStep(
  step: z.input<typeof workflowStepSchema> | undefined,
  actions: IngredientRecord[],
): string {
  if (!step) {
    return "No step selected.";
  }
  const action = actions.find((item) => item.id === Number(step.ingredient_id));
  if (!action) {
    return "Choose an ingredient template to describe this step.";
  }
  const operation = step.operation ? ` (${operationLabel(action, step.operation)})` : "";
  return `Run ${action.task_key_template}${operation} during ${step.run_phase} when ${step.run_condition}. If it succeeds, ${step.on_success}.`;
}

function workflowStepFormDefaults(
  action?: IngredientRecord,
  parameterOverrides?: Record<string, unknown> | null,
  payloadOverrides?: Record<string, unknown> | null,
): Pick<z.infer<typeof workflowStepSchema>, "operation" | "service_payload_values"> {
  const defaultPayload = { ...((action?.service_payload_template || action?.execution_payload || {}) as Record<string, unknown>) };
  const payload = { ...defaultPayload, ...(payloadOverrides || {}) };
  const allowed = getAllowedOperations(action);
  const params = (action?.service_exec_parameters || action?.execution_parameters || {}) as Record<string, unknown>;
  const operation = String(
    parameterOverrides?.operation || params.operation || allowed[0] || "",
  );
  return {
    operation,
    service_payload_values: payload,
  };
}

function buildExecutionParametersForStep(
  step: z.infer<typeof workflowStepSchema>,
  action: IngredientRecord | undefined,
  advancedOverrides: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const allowed = getAllowedOperations(action);
  const operation = String(step.operation || allowed[0] || "").trim();
  const merged = { ...(advancedOverrides || {}) };
  if (allowed.length > 0 && operation) {
    merged.operation = operation;
  }
  return Object.keys(merged).length > 0 ? merged : null;
}

function buildServicePayloadForStep(
  step: z.infer<typeof workflowStepSchema>,
  action: IngredientRecord | undefined,
): Record<string, unknown> | null {
  const payloadSchema = operationPayloadSchema(action, step.operation || "") || action?.payload_schema;
  const properties = schemaProperties(payloadSchema);
  const required = schemaRequired(payloadSchema);
  const values = step.service_payload_values || {};
  const payload: Record<string, unknown> = {};
  for (const key of Object.keys(properties)) {
    const value = values[key];
    if (value === undefined || value === null) {
      continue;
    }
    if (typeof value === "string" && value.trim() === "" && !required.has(key)) {
      continue;
    }
    payload[key] = value;
  }
  return Object.keys(payload).length > 0 ? payload : null;
}

function getAllowedOperations(action?: IngredientRecord): string[] {
  const params = (action?.service_exec_parameters || action?.execution_parameters || {}) as Record<string, unknown>;
  const raw = params.allowed_operations;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((item) => String(item).trim()).filter(Boolean);
}

function operationLabel(action: IngredientRecord | undefined, operation: string): string {
  const params = (action?.service_exec_parameters || action?.execution_parameters || {}) as Record<string, unknown>;
  const metadata = params.operation_metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const entry = (metadata as Record<string, unknown>)[operation];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const label = (entry as Record<string, unknown>).label;
      if (typeof label === "string" && label.trim()) {
        return label;
      }
    }
  }
  return titleize(operation.replace(/_/g, " "));
}

function operationPayloadSchema(action: IngredientRecord | undefined, operation: string): unknown {
  const params = (action?.service_exec_parameters || action?.execution_parameters || {}) as Record<string, unknown>;
  const metadata = params.operation_metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return null;
  }
  const entry = (metadata as Record<string, unknown>)[operation];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return null;
  }
  const schema = (entry as Record<string, unknown>).payload_schema;
  return schema && typeof schema === "object" && !Array.isArray(schema) ? schema : null;
}

function schemaProperties(schema: unknown): Record<string, { type?: string }> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return {};
  }
  const properties = (schema as Record<string, unknown>).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return {};
  }
  return properties as Record<string, { type?: string }>;
}

function schemaRequired(schema: unknown): Set<string> {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return new Set();
  }
  const required = (schema as Record<string, unknown>).required;
  if (!Array.isArray(required)) {
    return new Set();
  }
  return new Set(required.map((item) => String(item)));
}

function buildWorkflowPreview(
  steps: z.infer<typeof workflowStepSchema>[],
  actions: IngredientRecord[],
  workflowName: string,
  communicationsMode: "inherit" | "local",
  routes: Array<Pick<CommunicationRouteRecord, "label" | "execution_target" | "enabled">>,
): string {
  const fragments = steps
    .map((step, index) => {
      const action = actions.find((item) => item.id === Number(step.ingredient_id));
      if (!action) {
        return `step ${index + 1} is waiting for an ingredient template`;
      }
      return `${step.run_phase} -> ${action.task_key_template} (${titleize(action.execution_target)})`;
    })
    .filter(Boolean);
  const enabledRoutes = routes.filter((route) => route.enabled);
  const communicationsSummary = communicationsMode === "inherit"
    ? enabledRoutes.length
      ? `inherit ${enabledRoutes.length} communication policy route(s)`
      : "inherit no configured communication policy routes yet"
    : enabledRoutes.length
      ? `use ${enabledRoutes.length} recipe-specific communication route(s)`
      : "use recipe-specific communication routes with no enabled routes yet";
  if (!fragments.length) {
    return `${workflowName || "This recipe"} will ${communicationsSummary} once you add recipe steps.`;
  }
  return `${workflowName || "This recipe"} will ${communicationsSummary}, then run ${fragments.join(", then ")}.`;
}





function normalizeUiConfig(config: Record<string, unknown>): Record<string, string | boolean> {
  const next: Record<string, string | boolean> = {};
  for (const [key, value] of Object.entries(config)) {
    next[key] = typeof value === "boolean" ? value : String(value ?? "");
  }
  return next;
}

function serializeUiConfig(
  config: Record<string, string | boolean>,
  schema?: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === "boolean") {
      next[key] = value;
      continue;
    }
    const trimmed = value.trim();
    next[key] = isNumericOperatorConfigField(schema, key) && trimmed ? Number(trimmed) : trimmed;
  }
  return next;
}

function comparableOperatorConfig(
  config: Record<string, unknown>,
  schema?: Record<string, unknown>,
): string {
  const normalized: Record<string, unknown> = {};
  for (const key of Object.keys(config).sort()) {
    const value = config[key];
    if (typeof value === "boolean") {
      normalized[key] = value;
      continue;
    }
    if (typeof value === "number") {
      normalized[key] = Number.isFinite(value) ? value : "";
      continue;
    }
    const trimmed = String(value ?? "").trim();
    const numeric = isNumericOperatorConfigField(schema, key) && trimmed ? Number(trimmed) : NaN;
    normalized[key] = Number.isFinite(numeric) ? numeric : trimmed;
  }
  return JSON.stringify(normalized);
}

function isNumericOperatorConfigField(schema: Record<string, unknown> | undefined, key: string): boolean {
  const properties = schema?.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    const property = (properties as Record<string, Record<string, unknown>>)[key];
    const type = property ? String(property.type || "").toLowerCase() : "";
    if (type === "number" || type === "integer") {
      return true;
    }
  }
  return key.endsWith("_seconds");
}

function hasRequiredCredentialRequirement(requirements: Array<Record<string, unknown>> | undefined): boolean {
  return Boolean(requirements?.some((requirement) => requirement.required === true));
}

function editableCredentialRequirements(
  requirements: Array<Record<string, unknown>> | undefined,
): Array<Record<string, unknown>> {
  return requirements?.filter((requirement) => requirement.managed !== true) || [];
}

function activeCredentialRequirement(
  requirements: Array<Record<string, unknown>> | undefined,
  credentialType: string | null | undefined,
): Record<string, unknown> | undefined {
  if (!requirements?.length) {
    return undefined;
  }
  if (!credentialType) {
    return requirements[0];
  }
  return requirements.find((requirement) => requirement.credential_type === credentialType) || requirements[0];
}

function credentialPayloadFields(
  requirements: Array<Record<string, unknown>> | undefined,
  credentialType: string | null | undefined,
): Array<{ name: string; label: string; help?: string }> {
  const requirement = activeCredentialRequirement(requirements, credentialType);
  const schema = requirement?.credential_schema;
  if (schema && typeof schema === "object" && !Array.isArray(schema)) {
    const properties = (schema as Record<string, unknown>).properties;
    if (properties && typeof properties === "object" && !Array.isArray(properties)) {
      return Object.entries(properties as Record<string, Record<string, unknown>>).map(
        ([name, property]) => ({
          name,
          label: credentialPayloadFieldLabel(
            credentialType,
            name,
            String(property.title || titleize(name.replace(/_/g, " "))),
          ),
          help: credentialPayloadFieldHelp(credentialType, name),
        }),
      );
    }
  }
  const fallback = defaultCredentialField(credentialType);
  return [{
    name: fallback,
    label: credentialPayloadFieldLabel(
      credentialType,
      fallback,
      titleize(fallback.replace(/_/g, " ")),
    ),
    help: credentialPayloadFieldHelp(credentialType, fallback),
  }];
}

function buildCredentialPayload(
  requirements: Array<Record<string, unknown>> | undefined,
  credentialType: string | null | undefined,
  credentialField: string,
  credentialInput: string,
  credentialInputs: Record<string, string>,
): Record<string, string> | undefined {
  const fields = credentialPayloadFields(requirements, credentialType);
  if (fields.length === 1) {
    const value = credentialInput.trim();
    return credentialInputHasNewValue(value) ? { [credentialField]: value } : undefined;
  }
  const payload: Record<string, string> = {};
  for (const field of fields) {
    const value = (credentialInputs[field.name] || "").trim();
    if (credentialInputHasNewValue(value)) {
      payload[field.name] = value;
    }
  }
  return Object.keys(payload).length ? payload : undefined;
}

function credentialInputHasNewValue(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return Boolean(normalized && normalized !== "leave blank to keep existing");
}

function operatorConfigFields(
  schema: Record<string, unknown> | undefined,
  config: Record<string, string | boolean>,
): Array<{ name: string; label: string; type: string }> {
  const properties = schema?.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) {
    return Object.entries(properties as Record<string, Record<string, unknown>>).map(
      ([name, property]) => ({
        name,
        label: String(property.title || titleize(name.replace(/_/g, " "))),
        type: String(property.type || typeof config[name] || "string"),
      }),
    );
  }
  return Object.keys(config).map((name) => ({
    name,
    label: titleize(name.replace(/_/g, " ")),
    type: typeof config[name],
  }));
}

function defaultCredentialField(credentialType: string | null | undefined): string {
  if (credentialType === "stackstorm_api_key") {
    return "api_key";
  }
  if (credentialType === "kubernetes_kubeconfig") {
    return "kubeconfig";
  }
  if (credentialType === "git_repository_auth") {
    return "token";
  }
  return "token";
}

function credentialSlotLabel(credentialType: string | null | undefined): string {
  if (credentialType === "bakery_bootstrap_hmac") {
    return "PoundCake credential slot";
  }
  return "Credential key ID";
}

function credentialSlotHelp(credentialType: string | null | undefined): string {
  if (credentialType === "bakery_bootstrap_hmac") {
    return "Local PoundCake storage slot. Keep this as default for the normal Bakery connection.";
  }
  return "A named slot for this adapter credential. Use default for the normal connection; use another key only when the same adapter needs separate credentials for different targets.";
}

function credentialValueLabel(credentialType: string | null | undefined): string {
  if (credentialType === "bakery_bootstrap_hmac") {
    return "bootstrap-key";
  }
  return "Credential value";
}

function credentialPayloadFieldLabel(
  credentialType: string | null | undefined,
  fieldName: string,
  fallback: string,
): string {
  if (credentialType === "bakery_bootstrap_hmac") {
    if (fieldName === "hmac_key_id" || fieldName === "key_id") {
      return "bootstrap-key-id";
    }
    if (fieldName === "hmac_secret") {
      return "bootstrap-key";
    }
  }
  return fallback;
}

function credentialPayloadFieldHelp(
  credentialType: string | null | undefined,
  fieldName: string,
): string | undefined {
  if (credentialType !== "bakery_bootstrap_hmac") {
    return undefined;
  }
  if (fieldName === "hmac_key_id" || fieldName === "key_id") {
    return "Paste the bootstrap-key-id minted by the remote Bakery for this PoundCake monitor.";
  }
  if (fieldName === "hmac_secret") {
    return "Paste the bootstrap-key minted by the remote Bakery for this PoundCake monitor.";
  }
  return undefined;
}

function credentialFieldOptions(
  credentialType: string | null | undefined,
): Array<{ value: string; label: string }> {
  if (credentialType === "stackstorm_api_key") {
    return [
      { value: "api_key", label: "API key" },
      { value: "auth_token", label: "Auth token" },
    ];
  }
  if (credentialType === "kubernetes_kubeconfig") {
    return [
      { value: "kubeconfig", label: "Kubeconfig" },
      { value: "token", label: "Token" },
    ];
  }
  if (credentialType === "git_repository_auth") {
    return [
      { value: "token", label: "Token" },
      { value: "ssh_key_path", label: "SSH key path" },
    ];
  }
  return [
    { value: "token", label: "Token" },
    { value: "username", label: "Username" },
    { value: "password", label: "Password" },
  ];
}

function isCommunicationAction(action: IngredientRecord): boolean {
  return action.execution_engine === "bakery" && action.execution_purpose === "comms";
}

export default App;
