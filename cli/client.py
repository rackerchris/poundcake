"""HTTP client for the PoundCake CLI."""

from __future__ import annotations

from shared.types import JSONObject

import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Optional, TypeVar, cast

import httpx
from pydantic import BaseModel, TypeAdapter, ValidationError

from api.schemas.schemas import (
    AuthLoginRequest,
    AuthMeResponse,
    AuthPrincipalResponse,
    AuthProviderResponse,
    AuthRoleBindingCreate,
    AuthRoleBindingResponse,
    AuthRoleBindingUpdate,
    CommunicationActivityRecord,
    CommunicationActivityStatusRecord,
    CommunicationPolicyResponse,
    CommunicationPolicyUpdate,
    DeleteResponse,
    DirectRecipeRunReceipt,
    DirectRecipeRunRequest,
    DirectRecipeRunStatus,
    DishIngredientResponse,
    DeviceAuthorizationPollRequest,
    DeviceAuthorizationPollResponse,
    DeviceAuthorizationStartRequest,
    DeviceAuthorizationStartResponse,
    DishIngredientStatusResponse,
    DishStatusResponse,
    HealthResponse,
    IncidentTimelineResponse,
    IngredientResponse,
    IngredientStatusResponse,
    ObservabilityActivityRecord,
    ObservabilityActivityStatusRecord,
    ObservabilityOverviewResponse,
    OperatorActionAcceptedResponse,
    OrderStatusResponse,
    PrometheusRuleDetailResponse,
    PrometheusRuleListResponse,
    PrometheusRuleRuleCreateRequest,
    PrometheusRuleRuleResponse,
    PrometheusRuleRuleUpdateRequest,
    RecipeCreate,
    RecipeDetailResponse,
    RecipeIngredientStatusResponse,
    RecipeStatusResponse,
    RecipeUpdate,
    ScheduledTaskCreate,
    ScheduledTaskResponse,
    ScheduledTaskStatusResponse,
    ScheduledTaskUpdate,
    SessionResponse,
    ServicePluginConfigurationResponse,
    ServicePluginConfigurationUpdate,
    ServicePluginConnectionTestRequest,
    ServicePluginCredentialUpdate,
    ServicePluginHealthResponse,
    ServicePluginResponse,
    ServicePluginSummaryResponse,
    ServicePluginUpdate,
    SettingsResponse,
    SuppressionCreate,
    SuppressionDetailResponse,
    SuppressionResponse,
    SuppressionStatsResponse,
    SuppressionStatusResponse,
    SuppressionUpdate,
)
from api.core.http_client import request_with_retry_sync
from api.types import OrderScope, OrderType
from cli.session import SessionStore, StoredSession
from shared.internal_hmac import build_internal_hmac_headers

ModelT = TypeVar("ModelT", bound=BaseModel)


class PoundCakeClientError(RuntimeError):
    """Base exception for CLI client failures."""


class NotFoundError(PoundCakeClientError):
    """Raised when a requested resource cannot be found."""


@dataclass(frozen=True)
class RecipeAutomationCredential:
    """Signing credential exported for one recipe automation identity."""

    key_id: str
    secret: str = field(repr=False)


@dataclass
class LoginResult:
    """Structured login result returned by the auth endpoint."""

    session_id: str
    username: str
    expires_at: str
    provider: str
    role: str
    display_name: str | None = None
    is_superuser: bool = False
    permissions: list[str] | None = None
    token_type: str = "Bearer"


@dataclass
class ProviderInfo:
    """Enabled auth provider metadata."""

    name: str
    label: str
    login_mode: str
    cli_login_mode: str
    browser_login: bool = False
    device_login: bool = False
    password_login: bool = False


@dataclass
class AuthMeResult:
    """Current principal metadata."""

    username: str
    display_name: str | None
    provider: str
    role: str
    principal_type: str
    principal_id: int | None
    is_superuser: bool
    permissions: list[str]
    groups: list[str]
    expires_at: str | None = None


@dataclass
class DeviceAuthorizationStart:
    """CLI device authorization bootstrap payload."""

    provider: str
    device_code: str
    user_code: str
    verification_uri: str
    verification_uri_complete: str | None
    expires_in: int
    interval: int


class PoundCakeClient:
    """Client for interacting with the PoundCake API."""

    def __init__(
        self,
        base_url: str,
        token: Optional[str] = None,
        *,
        username: Optional[str] = None,
        password: Optional[str] = None,
        webhook_token: Optional[str] = None,
        session_store: SessionStore | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.token = token
        self.username = username
        self.password = password
        self.webhook_token = webhook_token
        self.session_store = session_store or SessionStore()
        self.session = None if token else self.session_store.get(self.base_url)
        self.headers: dict[str, str] = {}

    def _now_utc(self) -> str:
        return datetime.now(timezone.utc).isoformat()

    def _cookies(self, *, use_session: bool = True) -> dict[str, str] | None:
        if not use_session:
            return None
        if self.token:
            return {"session_token": self.token}
        if not self.session:
            return None
        return {"session_token": self.session.session_id}

    def _can_auto_login(self) -> bool:
        return bool(self.username and self.password and not self.token)

    def _password_login_capable_providers(self) -> list[ProviderInfo]:
        return [provider for provider in self.get_auth_providers() if provider.password_login]

    def _resolve_auto_login_provider(self) -> str:
        providers = self._password_login_capable_providers()
        if not providers:
            raise PoundCakeClientError("No password-based auth providers are enabled")
        if len(providers) == 1:
            return providers[0].name
        provider_names = ", ".join(provider.name for provider in providers)
        raise PoundCakeClientError(
            "Multiple password-based auth providers are enabled; "
            f"run 'poundcake auth login --provider <name>' first. Available: {provider_names}"
        )

    def ensure_authenticated(self) -> None:
        """Log in automatically when credentials were supplied but no session exists."""
        if self.token or self.session or not self._can_auto_login():
            return
        provider = self._resolve_auto_login_provider()
        self.login(provider, str(self.username), str(self.password))

    def _extract_error_detail(self, response: httpx.Response) -> str:
        content_type = response.headers.get("content-type", "")
        if "application/json" in content_type:
            try:
                data = response.json()
            except ValueError:
                data = None
            if isinstance(data, dict) and "detail" in data:
                detail = data["detail"]
                if isinstance(detail, dict):
                    return str(detail)
                return str(detail)
        text = response.text.strip()
        if text:
            return text
        return response.reason_phrase or f"HTTP {response.status_code}"

    def _decode_body(self, response: httpx.Response) -> Any:
        if not response.content:
            return {}
        content_type = response.headers.get("content-type", "")
        if "application/json" in content_type:
            return response.json()
        return response.text

    def _validate_model(self, payload: Any, model: type[ModelT], context: str) -> ModelT:
        try:
            return model.model_validate(payload)
        except ValidationError as exc:
            raise PoundCakeClientError(f"{context}: {exc}") from exc

    def _validate_model_dump(self, payload: Any, model: type[ModelT], context: str) -> JSONObject:
        validated = self._validate_model(payload, model, context)
        return cast(JSONObject, validated.model_dump(mode="json", by_alias=True))

    def _validate_list_dump(
        self, payload: Any, item_model: type[ModelT], context: str
    ) -> list[JSONObject]:
        if not isinstance(payload, list):
            raise PoundCakeClientError(context)
        validated: list[JSONObject] = []
        for item in payload:
            model = self._validate_model(item, item_model, context)
            validated.append(cast(JSONObject, model.model_dump(mode="json", by_alias=True)))
        return validated

    def _validate_list(self, payload: Any, item_model: type[ModelT], context: str) -> list[ModelT]:
        if not isinstance(payload, list):
            raise PoundCakeClientError(context)
        validated: list[ModelT] = []
        for item in payload:
            validated.append(self._validate_model(item, item_model, context))
        return validated

    def _validate_request_payload(
        self, payload: JSONObject, model: type[ModelT], context: str
    ) -> JSONObject:
        validated = self._validate_model(payload, model, context)
        return cast(
            JSONObject,
            validated.model_dump(mode="json", by_alias=True, exclude_none=True, exclude_unset=True),
        )

    def _request(
        self,
        method: str,
        path: str,
        *,
        json: Optional[JSONObject] = None,
        params: Optional[JSONObject] = None,
        use_session: bool = True,
        retry_auth: bool = True,
        extra_headers: Optional[dict[str, str]] = None,
        _refresh_attempted: bool = False,
    ) -> Any:
        if use_session:
            self.ensure_authenticated()

        if (
            use_session
            and not _refresh_attempted
            and self.session
            and (self.session.is_expired() or self.session.expires_at < self._now_utc())
        ):
            self.clear_session()
            if self._can_auto_login():
                self.ensure_authenticated()
                return self._request(
                    method,
                    path,
                    json=json,
                    params=params,
                    use_session=False,  # avoid loop during refresh
                    retry_auth=retry_auth,
                    extra_headers=extra_headers,
                    _refresh_attempted=True,
                )

        url = self._resolve_url(path)
        headers = dict(self.headers)
        if extra_headers:
            headers.update(extra_headers)
        response = request_with_retry_sync(
            method=method,
            url=url,
            headers=headers,
            json=json,
            params=params,
            cookies=self._cookies(use_session=use_session),
            timeout=30.0,
        )
        if response.status_code == 401 and self.session and not self.token:
            self.clear_session()
            if retry_auth and self._can_auto_login():
                self.ensure_authenticated()
                return self._request(
                    method,
                    path,
                    json=json,
                    params=params,
                    use_session=use_session,
                    retry_auth=False,
                    extra_headers=extra_headers,
                    _refresh_attempted=True,
                )
        try:
            response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            message = self._extract_error_detail(response)
            if response.status_code == 404:
                raise NotFoundError(message) from exc
            raise PoundCakeClientError(message) from exc
        return self._decode_body(response)

    def _resolve_url(self, path: str) -> str:
        normalized = str(path or "").strip()
        if not normalized:
            raise PoundCakeClientError("Request path is required")
        if normalized.startswith("http://") or normalized.startswith("https://"):
            return normalized
        if normalized.startswith("/api/"):
            return f"{self.base_url}{normalized}"
        if normalized.startswith("/"):
            return f"{self.base_url}/api/v1{normalized}"
        return f"{self.base_url}/api/v1/{normalized}"

    def clear_session(self) -> None:
        """Remove any stored session for this base URL."""
        self.session_store.delete(self.base_url)
        self.session = None

    def _store_login_payload(self, payload: Any) -> LoginResult:
        validated = self._validate_model(
            payload, SessionResponse, "Unexpected login response format"
        )
        result = LoginResult(
            session_id=str(validated.session_id),
            username=str(validated.username),
            expires_at=str(validated.expires_at),
            provider=str(validated.provider),
            role=str(validated.role),
            display_name=(None if validated.display_name is None else str(validated.display_name)),
            is_superuser=bool(validated.is_superuser),
            permissions=[str(item) for item in validated.permissions] or None,
            token_type=str(validated.token_type or "Bearer"),
        )
        session = StoredSession(
            session_id=result.session_id,
            username=result.username,
            expires_at=result.expires_at,
            provider=result.provider,
            role=result.role,
            display_name=result.display_name,
            is_superuser=result.is_superuser,
            permissions=result.permissions,
        )
        self.session_store.save(self.base_url, session)
        self.session = session
        return result

    def login(self, provider: str, username: str, password: str) -> LoginResult:
        """Authenticate with username/password and persist the session locally."""
        request_payload = self._validate_request_payload(
            {"provider": provider, "username": username, "password": password},
            AuthLoginRequest,
            "Invalid login request payload",
        )
        payload = self._request(
            "POST",
            "/api/v1/auth/login",
            json=request_payload,
            use_session=False,
        )
        validated = self._validate_model(
            payload, SessionResponse, "Unexpected login response format"
        )
        return self._store_login_payload(validated.model_dump(mode="json", by_alias=True))

    def logout(self) -> bool:
        """Attempt remote logout when a session exists, then clear the local session."""
        had_session = self.session is not None or self.token is not None
        if had_session:
            try:
                self._request("POST", "/api/v1/auth/logout", retry_auth=False)
            except PoundCakeClientError:
                pass
        self.clear_session()
        return had_session

    def api_request(
        self,
        method: str,
        path: str,
        *,
        json: Optional[JSONObject] = None,
        params: Optional[JSONObject] = None,
        use_session: bool = True,
        extra_headers: Optional[dict[str, str]] = None,
    ) -> Any:
        """Perform a direct API request through the authenticated CLI session."""
        return self._request(
            method.upper(),
            path,
            json=json,
            params=params,
            use_session=use_session,
            extra_headers=extra_headers,
        )

    def get_settings(self) -> SettingsResponse:
        payload = self._request("GET", "/api/v1/settings")
        return self._validate_model(
            payload, SettingsResponse, "Unexpected settings response format"
        )

    def get_auth_providers(self) -> list[ProviderInfo]:
        payload = self._request("GET", "/api/v1/auth/providers", use_session=False)
        try:
            validated = TypeAdapter(list[AuthProviderResponse]).validate_python(payload)
        except ValidationError as exc:
            raise PoundCakeClientError(f"Unexpected auth providers response format: {exc}") from exc
        return [
            ProviderInfo(
                name=str(item.name),
                label=str(item.label),
                login_mode=str(item.login_mode),
                cli_login_mode=str(item.cli_login_mode),
                browser_login=bool(item.browser_login),
                device_login=bool(item.device_login),
                password_login=bool(item.password_login),
            )
            for item in validated
        ]

    def auth_me(self) -> AuthMeResult:
        payload = self._request("GET", "/api/v1/auth/me")
        validated = self._validate_model(
            payload, AuthMeResponse, "Unexpected auth me response format"
        )
        return AuthMeResult(
            username=str(validated.username),
            display_name=(None if validated.display_name is None else str(validated.display_name)),
            provider=str(validated.provider),
            role=str(validated.role),
            principal_type=str(validated.principal_type),
            principal_id=(int(validated.principal_id) if validated.principal_id else None),
            is_superuser=bool(validated.is_superuser),
            permissions=[str(item) for item in validated.permissions],
            groups=[str(item) for item in validated.groups],
            expires_at=(None if validated.expires_at is None else str(validated.expires_at)),
        )

    def start_device_login(self, provider: str) -> DeviceAuthorizationStart:
        request_payload = self._validate_request_payload(
            {"provider": provider},
            DeviceAuthorizationStartRequest,
            "Invalid device authorization request payload",
        )
        payload = self._request(
            "POST",
            "/api/v1/auth/device/start",
            json=request_payload,
            use_session=False,
        )
        validated = self._validate_model(
            payload,
            DeviceAuthorizationStartResponse,
            "Unexpected device authorization response format",
        )
        return DeviceAuthorizationStart(
            provider=str(validated.provider or provider),
            device_code=str(validated.device_code),
            user_code=str(validated.user_code),
            verification_uri=str(validated.verification_uri),
            verification_uri_complete=(
                None
                if validated.verification_uri_complete is None
                else str(validated.verification_uri_complete)
            ),
            expires_in=int(validated.expires_in),
            interval=int(validated.interval),
        )

    def poll_device_login(self, provider: str, device_code: str) -> DeviceAuthorizationPollResponse:
        request_payload = self._validate_request_payload(
            {"provider": provider, "device_code": device_code},
            DeviceAuthorizationPollRequest,
            "Invalid device poll request payload",
        )
        payload = self._request(
            "POST",
            "/api/v1/auth/device/poll",
            json=request_payload,
            use_session=False,
        )
        validated = self._validate_model(
            payload,
            DeviceAuthorizationPollResponse,
            "Unexpected device poll response format",
        )
        if validated.session is not None:
            self._store_login_payload(validated.session.model_dump(mode="json", by_alias=True))
        return validated

    def list_auth_principals(
        self,
        *,
        provider: str | None = None,
        search: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[AuthPrincipalResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if provider:
            params["provider"] = provider
        if search:
            params["search"] = search
        payload = self._request("GET", "/api/v1/auth/principals", params=params)
        return self._validate_list(
            payload,
            AuthPrincipalResponse,
            "Unexpected auth principals response format",
        )

    def list_auth_bindings(self, *, provider: str | None = None) -> list[AuthRoleBindingResponse]:
        params: JSONObject | None = None
        if provider:
            params = {"provider": provider}
        payload = self._request("GET", "/api/v1/auth/bindings", params=params)
        return self._validate_list(
            payload,
            AuthRoleBindingResponse,
            "Unexpected auth bindings response format",
        )

    def create_auth_binding(self, payload: JSONObject) -> AuthRoleBindingResponse:
        request_payload = self._validate_request_payload(
            payload,
            AuthRoleBindingCreate,
            "Invalid auth binding request payload",
        )
        result = self._request("POST", "/api/v1/auth/bindings", json=request_payload)
        return self._validate_model(
            result,
            AuthRoleBindingResponse,
            "Unexpected auth binding response format",
        )

    def update_auth_binding(self, binding_id: int, payload: JSONObject) -> AuthRoleBindingResponse:
        request_payload = self._validate_request_payload(
            payload,
            AuthRoleBindingUpdate,
            "Invalid auth binding update payload",
        )
        result = self._request("PATCH", f"/api/v1/auth/bindings/{binding_id}", json=request_payload)
        return self._validate_model(
            result,
            AuthRoleBindingResponse,
            "Unexpected auth binding response format",
        )

    def delete_auth_binding(self, binding_id: int) -> DeleteResponse:
        result = self._request("DELETE", f"/api/v1/auth/bindings/{binding_id}")
        return self._validate_model(
            result, DeleteResponse, "Unexpected auth binding delete response format"
        )

    # Health and overview
    def health(self) -> HealthResponse:
        payload = self._request("GET", "/api/v1/health")
        return self._validate_model(payload, HealthResponse, "Unexpected health response format")

    def ready(self) -> HealthResponse:
        payload = self._request("GET", "/api/v1/ready")
        return self._validate_model(payload, HealthResponse, "Unexpected readiness response format")

    def health_status(self) -> HealthResponse:
        payload = self._request("GET", "/api/v1/health/status")
        return self._validate_model(
            payload, HealthResponse, "Unexpected health status response format"
        )

    def observability_overview(self) -> ObservabilityOverviewResponse:
        payload = self._request("GET", "/api/v1/observability/overview")
        return self._validate_model(
            payload,
            ObservabilityOverviewResponse,
            "Unexpected observability overview response format",
        )

    def list_observability_activity(
        self,
        *,
        activity_type: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[ObservabilityActivityStatusRecord]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if activity_type:
            params["type"] = activity_type
        payload = self._request("GET", "/api/v1/observability/activity/status", params=params)
        return self._validate_list(
            payload,
            ObservabilityActivityStatusRecord,
            "Unexpected observability activity response format",
        )

    def list_observability_activity_records(
        self,
        *,
        activity_type: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[ObservabilityActivityRecord]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if activity_type:
            params["type"] = activity_type
        payload = self._request("GET", "/api/v1/observability/activity", params=params)
        return self._validate_list(
            payload,
            ObservabilityActivityRecord,
            "Unexpected observability activity detail response format",
        )

    # Incidents / orders
    def list_order_statuses(
        self,
        *,
        processing_status: Optional[str] = None,
        alert_status: Optional[str] = None,
        alert_group_name: Optional[str] = None,
        req_id: Optional[str] = None,
        order_scope: OrderScope | None = None,
        order_type: OrderType | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[OrderStatusResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if processing_status:
            params["processing_status"] = processing_status
        if alert_status:
            params["alert_status"] = alert_status
        if alert_group_name:
            params["alert_group_name"] = alert_group_name
        if req_id:
            params["req_id"] = req_id
        if order_scope is not None:
            params["order_scope"] = order_scope
        if order_type is not None:
            params["order_type"] = order_type
        payload = self._request("GET", "/api/v1/orders/status", params=params)
        return self._validate_list(
            payload,
            OrderStatusResponse,
            "Unexpected order status response format",
        )

    def get_order_status(self, order_id: int) -> OrderStatusResponse:
        payload = self._request("GET", f"/api/v1/orders/{order_id}/status")
        return self._validate_model(
            payload,
            OrderStatusResponse,
            "Unexpected order status response format",
        )

    def get_order_timeline(self, order_id: int) -> IncidentTimelineResponse:
        payload = self._request("GET", f"/api/v1/orders/{order_id}/timeline")
        return self._validate_model(
            payload,
            IncidentTimelineResponse,
            "Unexpected order timeline response format",
        )

    def get_order_labels(self, order_id: int) -> JSONObject:
        payload = self.get_order_timeline(order_id)
        order = payload.order.model_dump(mode="json", by_alias=True)
        labels = order.get("labels")
        if not isinstance(labels, dict):
            raise PoundCakeClientError("Order timeline did not include labels")
        return labels

    # Communications activity
    def list_communications(
        self,
        *,
        status: Optional[str] = None,
        channel: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[CommunicationActivityStatusRecord]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        if channel:
            params["channel"] = channel
        payload = self._request("GET", "/api/v1/communications/activity/status", params=params)
        return self._validate_list(
            payload,
            CommunicationActivityStatusRecord,
            "Unexpected communications activity response format",
        )

    def list_communication_activity_records(
        self,
        *,
        status: Optional[str] = None,
        channel: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[CommunicationActivityRecord]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        if channel:
            params["channel"] = channel
        payload = self._request("GET", "/api/v1/communications/activity", params=params)
        return self._validate_list(
            payload,
            CommunicationActivityRecord,
            "Unexpected communications activity detail response format",
        )

    def get_communication(
        self, communication_id: str, *, limit: int = 1000
    ) -> CommunicationActivityStatusRecord:
        for item in self.list_communications(limit=limit):
            if str(item.communication_id) == str(communication_id):
                return item
        raise NotFoundError(f"Communication '{communication_id}' not found")

    # Suppressions
    def list_suppressions(
        self,
        *,
        status: Optional[str] = None,
        enabled: Optional[bool] = None,
        scope: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[SuppressionResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        if enabled is not None:
            params["enabled"] = str(enabled).lower()
        if scope:
            params["scope"] = scope
        payload = self._request("GET", "/api/v1/suppressions", params=params)
        return self._validate_list(
            payload,
            SuppressionResponse,
            "Unexpected suppressions response format",
        )

    def list_suppression_statuses(
        self,
        *,
        status: Optional[str] = None,
        enabled: Optional[bool] = None,
        scope: Optional[str] = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[SuppressionStatusResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if status:
            params["status"] = status
        if enabled is not None:
            params["enabled"] = str(enabled).lower()
        if scope:
            params["scope"] = scope
        payload = self._request("GET", "/api/v1/suppressions/status", params=params)
        return self._validate_list(
            payload,
            SuppressionStatusResponse,
            "Unexpected suppression status response format",
        )

    def get_suppression(self, suppression_id: int) -> SuppressionDetailResponse:
        payload = self._request("GET", f"/api/v1/suppressions/{suppression_id}")
        return self._validate_model(
            payload,
            SuppressionDetailResponse,
            "Unexpected suppression response format",
        )

    def create_suppression(self, payload: JSONObject) -> OperatorActionAcceptedResponse:
        request_payload = self._validate_request_payload(
            payload,
            SuppressionCreate,
            "Invalid create suppression payload",
        )
        response = self._request("POST", "/api/v1/suppressions", json=request_payload)
        return self._validate_model(
            response,
            OperatorActionAcceptedResponse,
            "Unexpected create suppression response format",
        )

    def cancel_suppression(self, suppression_id: int) -> OperatorActionAcceptedResponse:
        response = self._request("POST", f"/api/v1/suppressions/{suppression_id}/cancel")
        return self._validate_model(
            response,
            OperatorActionAcceptedResponse,
            "Unexpected cancel suppression response format",
        )

    def update_suppression(
        self, suppression_id: int, payload: JSONObject
    ) -> OperatorActionAcceptedResponse:
        request_payload = self._validate_request_payload(
            payload,
            SuppressionUpdate,
            "Invalid suppression update payload",
        )
        response = self._request(
            "PATCH", f"/api/v1/suppressions/{suppression_id}", json=request_payload
        )
        return self._validate_model(
            response,
            OperatorActionAcceptedResponse,
            "Unexpected suppression update response format",
        )

    def get_suppression_stats(self, suppression_id: int) -> SuppressionStatsResponse:
        payload = self._request("GET", f"/api/v1/suppressions/{suppression_id}/stats")
        return self._validate_model(
            payload,
            SuppressionStatsResponse,
            "Unexpected suppression stats response format",
        )

    # Workflow activity / dishes
    def list_dish_statuses(
        self,
        *,
        processing_status: Optional[str] = None,
        order_id: Optional[int] = None,
        order_scope: OrderScope | None = None,
        order_type: OrderType | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> list[DishStatusResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if processing_status:
            params["processing_status"] = processing_status
        if order_id is not None:
            params["order_id"] = order_id
        if order_scope is not None:
            params["order_scope"] = order_scope
        if order_type is not None:
            params["order_type"] = order_type
        payload = self._request("GET", "/api/v1/dishes/status", params=params)
        return self._validate_list(
            payload,
            DishStatusResponse,
            "Unexpected dish status response format",
        )

    def get_dish_status(self, dish_id: int, *, limit: int = 1000) -> DishStatusResponse:
        for item in self.list_dish_statuses(limit=limit):
            if int(item.id) == dish_id:
                return item
        raise NotFoundError(f"Workflow run '{dish_id}' not found")

    def get_dish_ingredient_status(self, dish_id: int) -> list[DishIngredientStatusResponse]:
        payload = self._request("GET", f"/api/v1/dishes/{dish_id}/ingredient-status")
        return self._validate_list(
            payload,
            DishIngredientStatusResponse,
            "Unexpected dish ingredient status response format",
        )

    def get_dish_ingredients(self, dish_id: int) -> list[DishIngredientResponse]:
        payload = self._request("GET", f"/api/v1/dishes/{dish_id}/ingredients")
        return self._validate_list(
            payload,
            DishIngredientResponse,
            "Unexpected dish ingredient response format",
        )

    def get_dish_ingredient_history(self, dish_id: int) -> list[DishIngredientResponse]:
        payload = self._request("GET", f"/api/v1/dishes/{dish_id}/ingredient-history")
        return self._validate_list(
            payload,
            DishIngredientResponse,
            "Unexpected dish ingredient history response format",
        )

    def get_order_execution_history(self, order_id: int) -> list[DishIngredientResponse]:
        payload = self._request("GET", f"/api/v1/orders/{order_id}/execution-history")
        return self._validate_list(
            payload,
            DishIngredientResponse,
            "Unexpected order execution history response format",
        )

    # Actions / ingredients
    def list_ingredients(
        self,
        *,
        service_type: Optional[str] = None,
        execution_target: Optional[str] = None,
        task_key_template: Optional[str] = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[IngredientResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        resolved_service_type = service_type or execution_target
        if resolved_service_type:
            params["service_type"] = resolved_service_type
        if task_key_template:
            params["task_key_template"] = task_key_template
        payload = self._request("GET", "/api/v1/service-registry/ingredients", params=params)
        return self._validate_list(
            payload,
            IngredientResponse,
            "Unexpected ingredients response format",
        )

    def list_ingredient_statuses(
        self,
        *,
        limit: int = 500,
        offset: int = 0,
    ) -> list[IngredientStatusResponse]:
        payload = self._request(
            "GET",
            "/api/v1/service-registry/ingredients/status",
            params={"limit": limit, "offset": offset},
        )
        return self._validate_list(
            payload,
            IngredientStatusResponse,
            "Unexpected ingredient status response format",
        )

    def get_ingredient(self, ingredient_id: int) -> IngredientResponse:
        payload = self._request("GET", f"/api/v1/service-registry/ingredients/{ingredient_id}")
        return self._validate_model(
            payload,
            IngredientResponse,
            "Unexpected ingredient response format",
        )

    # Workflows / recipes
    def _request_direct_recipe(
        self,
        method: str,
        path: str,
        credential: RecipeAutomationCredential,
        *,
        body: bytes = b"",
        idempotency_key: str | None = None,
    ) -> Any:
        url = self._resolve_url(path)
        headers = build_internal_hmac_headers(
            key_id=credential.key_id,
            secret=credential.secret,
            method=method,
            url_or_path=url,
            body=body,
            idempotency_key=idempotency_key,
        )
        if method == "POST":
            headers["Content-Type"] = "application/json"
        try:
            response = httpx.request(
                method, url, headers=headers, content=body, timeout=30.0, follow_redirects=False
            )
        except httpx.RequestError as exc:
            raise PoundCakeClientError(f"Direct recipe request failed: {exc}") from exc
        if not response.is_success:
            error = NotFoundError if response.status_code == 404 else PoundCakeClientError
            if response.is_redirect:
                raise error(f"HTTP {response.status_code}: Use the API's final base URL")
            raise error(f"HTTP {response.status_code}: {self._extract_error_detail(response)}")
        try:
            return self._decode_body(response)
        except ValueError as exc:
            raise PoundCakeClientError("Invalid JSON in direct recipe response") from exc

    def submit_direct_recipe_run(
        self,
        recipe_id: int,
        credential: RecipeAutomationCredential,
        *,
        idempotency_key: str,
        inputs: JSONObject,
    ) -> DirectRecipeRunReceipt:
        if not re.fullmatch(r"[!-~]{1,128}", idempotency_key):
            raise PoundCakeClientError(
                "Idempotency key must contain 1 to 128 printable ASCII characters without spaces"
            )
        try:
            request = DirectRecipeRunRequest(inputs=inputs)
            body = json.dumps(
                request.model_dump(mode="python"),
                ensure_ascii=False,
                allow_nan=False,
                separators=(",", ":"),
            ).encode("utf-8")
        except (TypeError, ValueError) as exc:
            raise PoundCakeClientError(
                "Run inputs must be a JSON object with valid JSON values"
            ) from exc
        payload = self._request_direct_recipe(
            "POST",
            f"/api/v1/recipes/{recipe_id}/runs",
            credential,
            body=body,
            idempotency_key=idempotency_key,
        )
        return self._validate_model(
            payload, DirectRecipeRunReceipt, "Unexpected direct recipe receipt"
        )

    def get_direct_recipe_run(
        self, recipe_id: int, order_id: int, credential: RecipeAutomationCredential
    ) -> DirectRecipeRunStatus:
        payload = self._request_direct_recipe(
            "GET", f"/api/v1/recipes/{recipe_id}/runs/{order_id}", credential
        )
        return self._validate_model(
            payload, DirectRecipeRunStatus, "Unexpected direct recipe status"
        )

    def list_recipes(
        self,
        *,
        name: Optional[str] = None,
        enabled: Optional[bool] = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[RecipeDetailResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if name:
            params["name"] = name
        if enabled is not None:
            params["enabled"] = str(enabled).lower()
        payload = self._request("GET", "/api/v1/recipes/", params=params)
        return self._validate_list(
            payload, RecipeDetailResponse, "Unexpected recipes response format"
        )

    def list_recipe_statuses(
        self,
        *,
        name: Optional[str] = None,
        enabled: Optional[bool] = None,
        limit: int = 500,
        offset: int = 0,
    ) -> list[RecipeStatusResponse]:
        params: JSONObject = {"limit": limit, "offset": offset}
        if name:
            params["name"] = name
        if enabled is not None:
            params["enabled"] = str(enabled).lower()
        payload = self._request("GET", "/api/v1/recipes/status", params=params)
        return self._validate_list(
            payload, RecipeStatusResponse, "Unexpected recipe status response format"
        )

    def get_recipe(self, recipe_id: int) -> RecipeDetailResponse:
        payload = self._request("GET", f"/api/v1/recipes/{recipe_id}")
        return self._validate_model(
            payload, RecipeDetailResponse, "Unexpected recipe response format"
        )

    def get_recipe_status(self, recipe_id: int) -> RecipeStatusResponse:
        payload = self._request("GET", f"/api/v1/recipes/{recipe_id}/status")
        return self._validate_model(
            payload, RecipeStatusResponse, "Unexpected recipe status response format"
        )

    def get_recipe_ingredient_status(
        self,
        recipe_id: int,
    ) -> list[RecipeIngredientStatusResponse]:
        payload = self._request("GET", f"/api/v1/recipes/{recipe_id}/ingredient-status")
        return self._validate_list(
            payload,
            RecipeIngredientStatusResponse,
            "Unexpected recipe ingredient status response format",
        )

    def get_recipe_by_name(self, recipe_name: str) -> RecipeDetailResponse:
        payload = self._request("GET", f"/api/v1/recipes/by-name/{recipe_name}")
        return self._validate_model(
            payload, RecipeDetailResponse, "Unexpected recipe-by-name response format"
        )

    def create_recipe(self, payload: JSONObject) -> RecipeDetailResponse:
        request_payload = self._validate_request_payload(
            payload,
            RecipeCreate,
            "Invalid create recipe payload",
        )
        response = self._request("POST", "/api/v1/recipes/", json=request_payload)
        return self._validate_model(
            response,
            RecipeDetailResponse,
            "Unexpected create recipe response format",
        )

    def update_recipe(self, recipe_id: int, payload: JSONObject) -> RecipeDetailResponse:
        request_payload = self._validate_request_payload(
            payload,
            RecipeUpdate,
            "Invalid update recipe payload",
        )
        response = self._request("PATCH", f"/api/v1/recipes/{recipe_id}", json=request_payload)
        return self._validate_model(
            response,
            RecipeDetailResponse,
            "Unexpected update recipe response format",
        )

    def delete_recipe(self, recipe_id: int) -> DeleteResponse:
        response = self._request("DELETE", f"/api/v1/recipes/{recipe_id}")
        return self._validate_model(
            response, DeleteResponse, "Unexpected delete recipe response format"
        )

    # Global communications policy
    def get_global_communications_policy(self) -> CommunicationPolicyResponse:
        payload = self._request("GET", "/api/v1/communications/policy")
        return self._validate_model(
            payload,
            CommunicationPolicyResponse,
            "Unexpected communications policy response format",
        )

    def set_global_communications_policy(self, payload: JSONObject) -> CommunicationPolicyResponse:
        request_payload = self._validate_request_payload(
            payload,
            CommunicationPolicyUpdate,
            "Invalid communications policy payload",
        )
        response = self._request("PUT", "/api/v1/communications/policy", json=request_payload)
        return self._validate_model(
            response,
            CommunicationPolicyResponse,
            "Unexpected communications policy update response format",
        )

    # --- Helper methods for E2E tests ---

    def post_webhook(self, payload: JSONObject) -> Any:
        """POST /api/v1/webhook with webhook bearer auth.

        Uses webhook_token (set via --webhook-token / POUNDCAKE_WEBHOOK_TOKEN).
        No session required — the route is auto-auth exempt.
        """
        if not self.webhook_token:
            raise PoundCakeClientError(
                "webhook_token required; set --webhook-token or POUNDCAKE_WEBHOOK_TOKEN"
            )
        return self._request(
            "POST",
            "/api/v1/webhook",
            json=payload,
            use_session=False,
            extra_headers={"Authorization": f"Bearer {self.webhook_token}"},
        )

    def list_plugins(self) -> list[ServicePluginSummaryResponse]:
        payload = self._request("GET", "/api/v1/plugins")
        return self._validate_list(
            payload,
            ServicePluginSummaryResponse,
            "Unexpected plugins response format",
        )

    def get_plugin(self, service_type: str) -> ServicePluginResponse:
        payload = self._request("GET", f"/api/v1/plugins/{service_type}")
        return self._validate_model(
            payload,
            ServicePluginResponse,
            "Unexpected plugin response format",
        )

    def update_plugin(self, service_type: str, payload: JSONObject) -> ServicePluginResponse:
        request_payload = self._validate_request_payload(
            payload,
            ServicePluginUpdate,
            "Invalid plugin update payload",
        )
        response = self._request("PATCH", f"/api/v1/plugins/{service_type}", json=request_payload)
        return self._validate_model(
            response,
            ServicePluginResponse,
            "Unexpected plugin update response format",
        )

    def get_plugin_configuration(self, service_type: str) -> ServicePluginConfigurationResponse:
        payload = self._request("GET", f"/api/v1/plugins/{service_type}/configuration")
        return self._validate_model(
            payload,
            ServicePluginConfigurationResponse,
            "Unexpected plugin configuration response format",
        )

    def update_plugin_configuration(
        self,
        service_type: str,
        config: JSONObject,
    ) -> ServicePluginConfigurationResponse:
        request_payload = self._validate_request_payload(
            {"config": config},
            ServicePluginConfigurationUpdate,
            "Invalid plugin configuration payload",
        )
        response = self._request(
            "PUT",
            f"/api/v1/plugins/{service_type}/configuration",
            json=request_payload,
        )
        return self._validate_model(
            response,
            ServicePluginConfigurationResponse,
            "Unexpected plugin configuration update response format",
        )

    def update_plugin_credential(
        self,
        service_type: str,
        payload: JSONObject,
    ) -> ServicePluginConfigurationResponse:
        request_payload = self._validate_request_payload(
            payload,
            ServicePluginCredentialUpdate,
            "Invalid plugin credential payload",
        )
        response = self._request(
            "PUT",
            f"/api/v1/plugins/{service_type}/credentials",
            json=request_payload,
        )
        return self._validate_model(
            response,
            ServicePluginConfigurationResponse,
            "Unexpected plugin credential response format",
        )

    def test_plugin_connection(
        self,
        service_type: str,
        *,
        config: JSONObject | None = None,
        credential_key_id: str = "default",
    ) -> OperatorActionAcceptedResponse:
        request_payload = self._validate_request_payload(
            {
                "config": config,
                "credential_key_id": credential_key_id,
            },
            ServicePluginConnectionTestRequest,
            "Invalid plugin connection test payload",
        )
        response = self._request(
            "POST",
            f"/api/v1/plugins/{service_type}/test-connection",
            json=request_payload,
        )
        return self._validate_model(
            response,
            OperatorActionAcceptedResponse,
            "Unexpected plugin test connection response format",
        )

    def get_plugin_health(self, service_type: str) -> ServicePluginHealthResponse:
        payload = self._request("GET", f"/api/v1/plugins/{service_type}/health")
        return self._validate_model(
            payload,
            ServicePluginHealthResponse,
            "Unexpected plugin health response format",
        )

    def reload_prometheus_config(self) -> OperatorActionAcceptedResponse:
        payload = self._request("POST", "/api/v1/plugins/prometheus/reload")
        return self._validate_model(
            payload,
            OperatorActionAcceptedResponse,
            "Unexpected Prometheus reload response format",
        )

    def list_prometheus_rules(self, *, namespace: str | None = None) -> PrometheusRuleListResponse:
        params: JSONObject | None = None
        if namespace:
            params = {"namespace": namespace}
        payload = self._request("GET", "/api/v1/plugins/k8s/prometheus-rules", params=params)
        return self._validate_model(
            payload,
            PrometheusRuleListResponse,
            "Unexpected Prometheus rules response format",
        )

    def get_prometheus_rule(
        self,
        *,
        crd_name: str,
        namespace: str | None = None,
    ) -> PrometheusRuleDetailResponse:
        params: JSONObject | None = {"namespace": namespace} if namespace else None
        payload = self._request(
            "GET",
            f"/api/v1/plugins/k8s/prometheus-rules/{crd_name}",
            params=params,
        )
        return self._validate_model(
            payload,
            PrometheusRuleDetailResponse,
            "Unexpected Prometheus rule detail response format",
        )

    def get_prometheus_rule_rule(
        self,
        *,
        crd_name: str,
        group_name: str,
        rule_name: str,
        namespace: str | None = None,
    ) -> PrometheusRuleRuleResponse:
        params: JSONObject = {"group_name": group_name}
        if namespace:
            params["namespace"] = namespace
        payload = self._request(
            "GET",
            f"/api/v1/plugins/k8s/prometheus-rules/{crd_name}/rules/{rule_name}",
            params=params,
        )
        return self._validate_model(
            payload,
            PrometheusRuleRuleResponse,
            "Unexpected Prometheus rule response format",
        )

    def update_prometheus_rule_rule(
        self,
        *,
        crd_name: str,
        rule_name: str,
        group_name: str,
        rule_data: JSONObject,
        namespace: str | None = None,
    ) -> PrometheusRuleRuleResponse:
        params: JSONObject | None = {"namespace": namespace} if namespace else None
        request_payload = self._validate_request_payload(
            {"group_name": group_name, "rule_data": rule_data},
            PrometheusRuleRuleUpdateRequest,
            "Invalid Prometheus rule update payload",
        )
        payload = self._request(
            "PUT",
            f"/api/v1/plugins/k8s/prometheus-rules/{crd_name}/rules/{rule_name}",
            params=params,
            json=request_payload,
        )
        return self._validate_model(
            payload,
            PrometheusRuleRuleResponse,
            "Unexpected Prometheus rule update response format",
        )

    def create_prometheus_rule_rule(
        self,
        *,
        crd_name: str,
        group_name: str,
        rule_name: str,
        rule_data: JSONObject,
        namespace: str | None = None,
    ) -> PrometheusRuleRuleResponse:
        params: JSONObject | None = {"namespace": namespace} if namespace else None
        request_payload = self._validate_request_payload(
            {
                "group_name": group_name,
                "rule_name": rule_name,
                "rule_data": rule_data,
            },
            PrometheusRuleRuleCreateRequest,
            "Invalid Prometheus rule create payload",
        )
        payload = self._request(
            "POST",
            f"/api/v1/plugins/k8s/prometheus-rules/{crd_name}/rules",
            params=params,
            json=request_payload,
        )
        return self._validate_model(
            payload,
            PrometheusRuleRuleResponse,
            "Unexpected Prometheus rule create response format",
        )

    def delete_prometheus_rule_rule(
        self,
        *,
        crd_name: str,
        group_name: str,
        rule_name: str,
        namespace: str | None = None,
    ) -> OperatorActionAcceptedResponse:
        params: JSONObject = {"group_name": group_name}
        if namespace:
            params["namespace"] = namespace
        payload = self._request(
            "DELETE",
            f"/api/v1/plugins/k8s/prometheus-rules/{crd_name}/rules/{rule_name}",
            params=params,
        )
        return self._validate_model(
            payload,
            OperatorActionAcceptedResponse,
            "Unexpected Prometheus rule delete response format",
        )

    def sync_genestack_monitoring_content(self) -> OperatorActionAcceptedResponse:
        payload = self._request(
            "POST",
            "/api/v1/plugins/genestack_monitoring/sync-content",
            json={},
        )
        return self._validate_model(
            payload,
            OperatorActionAcceptedResponse,
            "Unexpected Genestack content sync response format",
        )

    def export_genestack_alert_updates(
        self,
        *,
        crd_name: str,
        group_name: str,
        rule_name: str,
        namespace: str | None = None,
    ) -> OperatorActionAcceptedResponse:
        payload = self._request(
            "POST",
            "/api/v1/plugins/genestack_monitoring/export-alert-updates",
            json={
                "namespace": namespace,
                "crd_name": crd_name,
                "group_name": group_name,
                "rule_name": rule_name,
            },
        )
        return self._validate_model(
            payload,
            OperatorActionAcceptedResponse,
            "Unexpected Genestack alert export response format",
        )

    def list_scheduled_tasks(
        self,
        *,
        task_type: str | None = None,
        service_type: str | None = None,
    ) -> list[ScheduledTaskResponse]:
        params: JSONObject = {}
        if task_type:
            params["task_type"] = task_type
        if service_type:
            params["service_type"] = service_type
        payload = self._request("GET", "/api/v1/scheduled-tasks", params=params or None)
        return self._validate_list(
            payload,
            ScheduledTaskResponse,
            "Unexpected scheduled tasks response format",
        )

    def list_scheduled_task_statuses(
        self,
        *,
        task_type: str | None = None,
        service_type: str | None = None,
    ) -> list[ScheduledTaskStatusResponse]:
        params: JSONObject = {}
        if task_type:
            params["task_type"] = task_type
        if service_type:
            params["service_type"] = service_type
        payload = self._request("GET", "/api/v1/scheduled-tasks/status", params=params or None)
        return self._validate_list(
            payload,
            ScheduledTaskStatusResponse,
            "Unexpected scheduled task status response format",
        )

    def get_scheduled_task(self, task_id: int) -> ScheduledTaskResponse:
        payload = self._request("GET", f"/api/v1/scheduled-tasks/{task_id}")
        return self._validate_model(
            payload,
            ScheduledTaskResponse,
            "Unexpected scheduled task response format",
        )

    def create_scheduled_task(self, payload: JSONObject) -> ScheduledTaskResponse:
        request_payload = self._validate_request_payload(
            payload,
            ScheduledTaskCreate,
            "Invalid scheduled task create payload",
        )
        response = self._request("POST", "/api/v1/scheduled-tasks", json=request_payload)
        return self._validate_model(
            response,
            ScheduledTaskResponse,
            "Unexpected scheduled task create response format",
        )

    def update_scheduled_task(self, task_id: int, payload: JSONObject) -> ScheduledTaskResponse:
        request_payload = self._validate_request_payload(
            payload,
            ScheduledTaskUpdate,
            "Invalid scheduled task update payload",
        )
        response = self._request(
            "PATCH",
            f"/api/v1/scheduled-tasks/{task_id}",
            json=request_payload,
        )
        return self._validate_model(
            response,
            ScheduledTaskResponse,
            "Unexpected scheduled task update response format",
        )

    def delete_scheduled_task(self, task_id: int) -> ScheduledTaskResponse:
        response = self._request("DELETE", f"/api/v1/scheduled-tasks/{task_id}")
        return self._validate_model(
            response,
            ScheduledTaskResponse,
            "Unexpected scheduled task delete response format",
        )

    def run_scheduled_task_now(self, task_id: int) -> ScheduledTaskStatusResponse:
        response = self._request("POST", f"/api/v1/scheduled-tasks/{task_id}/run-now")
        return self._validate_model(
            response,
            ScheduledTaskStatusResponse,
            "Unexpected scheduled task run-now response format",
        )

    def get_activity_suppressed(self, suppression_id: int) -> Any:
        """GET /activity/suppressed?suppression_id={id}.

        Returns list of suppressed activity records.
        """
        return self._request(
            "GET",
            "/activity/suppressed",
            params={"suppression_id": suppression_id},
        )
