"""Shared order intake boundary."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from api.core.time import utc_now_db
from api.core.logging import get_logger
from api.models.models import (
    DirectRecipeRun,
    Order,
    Recipe,
    RecipeIngredient,
    ScheduledTask,
    ServicePlugin,
)
from api.plugins.contract import ServicePluginContractError
from api.schemas.schemas import DirectRecipeRunReceipt, DirectRecipeRunStatus, OrderCreate
from api.services.direct_recipe_inputs import validate_run_inputs
from api.services.order_types import ensure_raw_data_order_type, is_direct_recipe_order
from api.services.workflow_repo_sync import direct_recipe_input_schema
from api.types import DIRECT_RECIPE_ORDER_TYPE, JSONObject, JSONValue, MANUAL_ORDER_TYPE

logger = get_logger(__name__)

DIRECT_TERMINAL_ERRORS = {
    "failed": "execution_failed",
    "errored": "execution_error",
    "timeout": "execution_timeout",
    "canceled": "execution_canceled",
}


def _direct_receipt(run: DirectRecipeRun, order: Order) -> DirectRecipeRunReceipt:
    return DirectRecipeRunReceipt(
        order_id=order.id,
        recipe_id=run.recipe_id,
        req_id=order.req_id,
        status_url=f"/api/v1/recipes/{run.recipe_id}/runs/{order.id}",
    )


async def read_direct_recipe_run(
    db: AsyncSession, *, principal_id: int, recipe_id: int, order_id: int
) -> DirectRecipeRunStatus:
    result = await db.execute(
        select(DirectRecipeRun, Order)
        .join(Order, Order.id == DirectRecipeRun.order_id)
        .where(
            DirectRecipeRun.principal_id == principal_id,
            DirectRecipeRun.recipe_id == recipe_id,
            DirectRecipeRun.order_id == order_id,
        )
    )
    row = result.one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Recipe run not found")
    run, order = row
    state = {"new": "queued", "processing": "running", "complete": "succeeded"}.get(
        order.processing_status, order.processing_status
    )
    updated_at = order.updated_at.replace(tzinfo=timezone.utc)
    return DirectRecipeRunStatus(
        **_direct_receipt(run, order).model_dump(),
        state=state,
        submitted_at=order.created_at.replace(tzinfo=timezone.utc),
        updated_at=updated_at,
        finished_at=None if state in {"queued", "running"} else updated_at,
        error_code=run.error_code or DIRECT_TERMINAL_ERRORS.get(order.processing_status),
    )


async def submit_direct_recipe_run(
    db: AsyncSession,
    *,
    principal_id: int,
    recipe_id: int,
    granted_recipe_ids: set[int],
    key: str,
    inputs: JSONObject,
) -> DirectRecipeRunReceipt:
    try:
        canonical = json.dumps(
            [recipe_id, inputs], sort_keys=True, separators=(",", ":"), allow_nan=False
        )
    except (ValueError, RecursionError):
        raise HTTPException(status_code=422, detail="Invalid JSON inputs") from None
    digest = sha256(canonical.encode()).hexdigest()
    key_bytes = key.encode("ascii")

    async def replay() -> DirectRecipeRunReceipt | None:
        result = await db.execute(
            select(DirectRecipeRun, Order)
            .join(Order, Order.id == DirectRecipeRun.order_id)
            .where(
                DirectRecipeRun.principal_id == principal_id,
                DirectRecipeRun.idempotency_key == key_bytes,
            )
        )
        row = result.one_or_none()
        if row is None:
            return None
        run, order = row
        if run.request_digest != digest:
            raise HTTPException(status_code=409, detail="Idempotency key already used")
        return _direct_receipt(run, order)

    async def submit() -> DirectRecipeRunReceipt:
        prior = await replay()
        if prior is not None:
            return prior
        if recipe_id not in granted_recipe_ids:
            raise HTTPException(status_code=403, detail="Recipe grant required")

        recipe = await db.get(Recipe, recipe_id)
        if recipe is None or recipe.deleted:
            raise HTTPException(status_code=404, detail="Recipe not found")
        input_schema = direct_recipe_input_schema(recipe)
        if input_schema is None:
            raise HTTPException(
                status_code=409, detail="Recipe is unavailable for direct execution"
            )
        eligible = await db.scalar(
            select(RecipeIngredient.id)
            .where(
                RecipeIngredient.recipe_id == recipe_id,
                RecipeIngredient.run_phase.in_(("firing", "both")),
                RecipeIngredient.run_condition == "always",
            )
            .limit(1)
        )
        if eligible is None:
            raise HTTPException(status_code=409, detail="Recipe has no direct execution steps")
        try:
            validate_run_inputs(inputs, input_schema)
        except ServicePluginContractError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from None

        req_id = f"direct-recipe-{uuid4().hex}"
        order = Order(
            req_id=req_id,
            fingerprint=req_id,
            alert_status="firing",
            processing_status="new",
            remediation_outcome="none",
            alert_group_name=recipe.name,
            labels={},
            annotations={},
            raw_data={"order_type": DIRECT_RECIPE_ORDER_TYPE},
            starts_at=utc_now_db(),
        )
        db.add(order)
        await db.flush()
        run = DirectRecipeRun(
            order_id=order.id,
            recipe_id=recipe_id,
            principal_id=principal_id,
            idempotency_key=key_bytes,
            request_digest=digest,
            inputs=inputs,
        )
        db.add(run)
        return _direct_receipt(run, order)

    try:
        receipt = await submit()
        await db.commit()
    except IntegrityError:
        # The losing transaction must release its order and take a fresh snapshot.
        await db.rollback()
        receipt = await replay()
        if receipt is None:
            raise
        return receipt
    logger.info(
        "Direct recipe run accepted",
        extra={"principal_id": principal_id, "recipe_id": recipe_id, "order_id": receipt.order_id},
    )
    return receipt


@dataclass(frozen=True)
class OperatorActionOrderSubmission:
    order_id: int
    order_req_id: str
    service_type: str
    service_exec: str
    submitted_at: datetime


async def create_manual_order(
    *,
    db: AsyncSession,
    payload: OrderCreate,
) -> Order:
    """Create a manual order through the shared control-plane intake path."""

    if payload.processing_status != "new":
        raise HTTPException(
            status_code=400,
            detail="orders must enter the control plane with processing_status='new'",
        )

    create_data = payload.model_dump()
    create_data.pop("fingerprint_when_active", None)
    try:
        create_data["raw_data"] = ensure_raw_data_order_type(
            create_data.get("raw_data"),
            MANUAL_ORDER_TYPE,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if is_direct_recipe_order(create_data["raw_data"]):
        raise HTTPException(status_code=400, detail="Direct runs require the recipe runs endpoint")

    order = Order(**create_data)
    db.add(order)
    await db.flush()

    raw_data = payload.raw_data if isinstance(payload.raw_data, dict) else {}
    scheduled_task_id = raw_data.get("scheduled_task_id")
    now = utc_now_db()
    if scheduled_task_id is not None:
        task = await db.get(ScheduledTask, int(scheduled_task_id))
        if task is not None:
            task.status = "queued"
            task.last_order_id = order.id
            task.last_order_req_id = order.req_id
            task.updated_at = now

    task_type = str(raw_data.get("task_type") or "").strip().lower()
    service_type = str(raw_data.get("service_type") or "").strip().lower()
    if task_type == "plugin_health_check" and service_type:
        result = await db.execute(
            select(ServicePlugin).where(ServicePlugin.service_type == service_type)
        )
        plugin_row = result.scalar_one_or_none()
        if plugin_row is not None:
            timeout = int(raw_data.get("timeout_seconds") or 60)
            plugin_row.health_check_state = "queued"
            plugin_row.health_check_order_id = order.id
            plugin_row.health_check_started_at = now
            plugin_row.health_check_grace_until = now + timedelta(seconds=max(timeout, 60))
            plugin_row.updated_at = now

    await db.commit()
    await db.refresh(order)
    result = await db.execute(select(Order).where(Order.id == order.id))
    return result.unique().scalars().first() or order


async def submit_operator_action_order(
    *,
    db: AsyncSession,
    req_id: str,
    recipe_name: str,
    service_type: str,
    service_exec: str,
    task_key_template: str,
    service_payload: dict[str, JSONValue],
) -> OperatorActionOrderSubmission:
    """Submit a provider-mutating operator action through order intake."""

    normalized_req_id = (req_id or "operator-action")[:100]
    normalized_service_type = service_type.strip().lower()
    normalized_service_exec = service_exec.strip()
    normalized_task_key = task_key_template.strip()
    payload = OrderCreate(
        req_id=normalized_req_id,
        fingerprint=f"operator-action:{recipe_name}:{normalized_req_id}"[:255],
        alert_status="firing",
        processing_status="new",
        is_active=True,
        remediation_outcome="pending",
        alert_group_name=recipe_name,
        severity="operator",
        instance=normalized_service_type,
        correlation_key=None,
        labels={
            "alertname": recipe_name,
            "service_type": normalized_service_type,
            "service_exec": normalized_service_exec,
        },
        annotations={},
        raw_data={
            "order_type": MANUAL_ORDER_TYPE,
            "operator_action": True,
            "recipe_name": recipe_name,
            "service_type": normalized_service_type,
            "service_exec": normalized_service_exec,
            "task_key_template": normalized_task_key,
            "service_payload": dict(service_payload),
        },
        starts_at=utc_now_db(),
    )
    order = await create_manual_order(db=db, payload=payload)
    return OperatorActionOrderSubmission(
        order_id=order.id,
        order_req_id=order.req_id,
        service_type=normalized_service_type,
        service_exec=normalized_service_exec,
        submitted_at=order.starts_at,
    )
