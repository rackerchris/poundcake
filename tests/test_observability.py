"""Tests for mission-control observability feeds."""

from __future__ import annotations

from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.dialects import mysql

from api.api.observability import _load_communication_activity
from api.core.config import get_settings
from api.core.database import get_db
from api.main import app
from api.services.auth_service import AuthContext


@pytest.fixture
def communication_db(monkeypatch: pytest.MonkeyPatch, order_type: str) -> None:
    ingredient = SimpleNamespace(
        id=301,
        service_type="bakery",
        destination_target="ops",
        service_exec_status="failed",
        service_exec_id="private-operation-301",
        service_exec_error=(
            "Delivery failed: Authorization: Bearer private-bearer "
            'password=private-password {"refresh_token":"private-refresh token"}'
        ),
        service_exec_actual_outcome={
            "ticket_id": "private-ticket-301",
            "provider_reference_id": "private-provider-301",
            "credentials": {"token": "private-outcome"},
        },
        updated_at=datetime(2026, 7, 8, tzinfo=timezone.utc),
    )
    order = SimpleNamespace(
        id=88,
        raw_data={"order_type": order_type},
        alert_group_name="NodeDown",
        processing_status="processing",
    )
    db = AsyncMock()

    def execute(statement: Any) -> MagicMock:
        result = MagicMock()
        result.all.return_value = (
            [(ingredient, None, order)]
            if statement.column_descriptions[0]["name"] == "DishIngredient"
            else []
        )
        result.scalars.return_value.all.return_value = []
        result.unique.return_value.scalars.return_value.all.return_value = []
        return result

    db.execute.side_effect = execute
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("role", "order_type"),
    [("reader", "webhook_alert"), ("admin", "webhook_alert"), ("admin", "direct_recipe")],
)
@pytest.mark.usefixtures("communication_db")
async def test_communication_activity_projections(
    monkeypatch: pytest.MonkeyPatch, role: str, order_type: str
) -> None:
    monkeypatch.setattr(get_settings(), "auth_enabled", True)
    context = AuthContext(
        provider="local",
        subject_id=role,
        username=role,
        display_name=role,
        groups=[],
        role=role,
        principal_type="user",
        is_superuser=False,
        permissions=[],
    )
    monkeypatch.setattr(
        "api.api.auth.rehydrate_session_context", AsyncMock(return_value=(context, None))
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        status = await client.get(
            "/api/v1/communications/activity/status",
            params={"channel": "bakery", "status": "failed"},
        )
        feed = await client.get("/api/v1/observability/activity?type=communication")
        feed_status = await client.get("/api/v1/observability/activity/status?type=communication")
        detail = await client.get("/api/v1/communications/activity") if role == "admin" else None

    for response in (status, feed, feed_status):
        assert response.status_code == 200, response.text
        assert "private-" not in response.text
        for key in ("ticket_id", "provider_reference_id", "operation_id", "last_error"):
            assert key not in response.text

    [communication] = status.json()
    assert communication["communication_id"] == "301"
    assert communication["reference_id"] == "88"
    assert communication["lifecycle_state"] == "failed"
    assert communication["destination"] == "bakery:ops"
    [activity] = feed.json()
    assert activity.pop("metadata") == {"reference_type": "incident", "reference_id": "88"}
    assert feed_status.json() == [activity]
    assert activity["summary"] == "bakery:ops"
    assert activity["status"] == "failed"
    assert activity["link_hint"] == "/orders/88?communication=301"

    if detail is not None:
        assert detail.status_code == 200, detail.text
        [row] = detail.json()
        if order_type == "direct_recipe":
            for key in ("ticket_id", "provider_reference_id", "operation_id", "last_error"):
                assert row[key] is None
            return
        assert row["ticket_id"] == "private-ticket-301"
        assert row["provider_reference_id"] == "private-provider-301"
        assert row["operation_id"] == "private-operation-301"
        assert row["last_error"].startswith("Delivery failed:")
        assert row["last_error"].count("[redacted]") == 3
        for value in ("private-bearer", "private-password", "private-refresh", "private-outcome"):
            assert value not in detail.text


class _EmptyResult:
    def all(self) -> list[Any]:
        return []


class _CapturingDb:
    def __init__(self) -> None:
        self.statement: Any = None

    async def execute(self, statement: Any) -> _EmptyResult:
        self.statement = statement
        return _EmptyResult()


@pytest.mark.asyncio
async def test_communication_activity_only_loads_comms_ingredients() -> None:
    db = _CapturingDb()

    await _load_communication_activity(db, limit=25)  # type: ignore[arg-type]

    compiled = str(
        db.statement.compile(
            dialect=mysql.dialect(),
            compile_kwargs={"literal_binds": True},
        )
    )
    assert "ingredients.ingredient_purpose = 'comms'" in compiled
    assert "JOIN recipe_ingredients" in compiled
    assert "JOIN ingredients" in compiled


@pytest.mark.asyncio
async def test_communication_activity_keeps_health_check_comms_rows() -> None:
    db = _CapturingDb()

    await _load_communication_activity(  # type: ignore[arg-type]
        db,
        exclude_plugin_health_checks=True,
        limit=25,
    )

    compiled = str(
        db.statement.compile(
            dialect=mysql.dialect(),
            compile_kwargs={"literal_binds": True},
        )
    )
    assert "plugin-health-check" not in compiled


def test_timeline_order_includes_alert_context() -> None:
    from datetime import datetime, timezone
    from types import SimpleNamespace

    from api.api.orders import _serialize_timeline_order

    now = datetime(2026, 7, 8, tzinfo=timezone.utc)
    order = SimpleNamespace(
        id=88,
        req_id="req-88",
        raw_data={"order_type": "webhook_alert", "generatorURL": "https://prom.example/graph"},
        alert_status="firing",
        alert_group_name="NodeDown",
        processing_status="resolving",
        is_active=True,
        remediation_outcome="pending",
        clear_timeout_sec=300,
        clear_deadline_at=None,
        clear_timed_out_at=None,
        auto_close_eligible=False,
        severity="critical",
        instance="compute-1",
        correlation_key="node:compute-1",
        counter=1,
        starts_at=now,
        ends_at=None,
        order_lifetime_secs=None,
        communications=[],
        created_at=now,
        updated_at=now,
        labels={"instance": "compute-1", "namespace": "openstack"},
        annotations={
            "summary": "Node compute-1 is down",
            "runbook_url": "https://runbooks.example/node",
        },
        fingerprint="fp-88",
        fingerprint_when_active="fp-88",
    )

    payload = _serialize_timeline_order(order)  # type: ignore[arg-type]
    assert payload.fingerprint == "fp-88"
    assert payload.annotations["summary"] == "Node compute-1 is down"
    assert payload.raw_data["generatorURL"] == "https://prom.example/graph"
    assert payload.labels["namespace"] == "openstack"
