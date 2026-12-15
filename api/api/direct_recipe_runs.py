"""Scoped automation recipe submission and owner-only status."""

from typing import Annotated

from fastapi import APIRouter, Depends, Header, HTTPException, Path, Response
from sqlalchemy.ext.asyncio import AsyncSession

from api.api.auth import require_service
from api.core.config import get_settings
from api.core.database import get_db
from api.schemas.schemas import (
    DirectRecipeRunReceipt,
    DirectRecipeRunRequest,
    DirectRecipeRunStatus,
)
from api.services.auth_service import AuthContext
from api.services.order_intake import read_direct_recipe_run, submit_direct_recipe_run

router = APIRouter()
RecordID = Annotated[int, Path(gt=0, le=2147483647)]
IdempotencyKey = Annotated[str, Header(min_length=1, max_length=128, pattern=r"^[!-~]+$")]


def _automation_principal(
    context: AuthContext = Depends(require_service),
) -> tuple[int, set[int]]:
    grants = get_settings().direct_recipe_clients.get(context.service_type or "")
    if (
        context.service_plugin_id is None
        or context.plugin_type != "internal_plugin"
        or context.credential_scope != "poundcake_control_plane"
        or grants is None
    ):
        raise HTTPException(status_code=403, detail="Recipe automation identity required")
    return context.service_plugin_id, grants


@router.post("/recipes/{recipe_id}/runs", response_model=DirectRecipeRunReceipt, status_code=202)
async def submit_run(
    recipe_id: RecordID,
    payload: DirectRecipeRunRequest,
    idempotency_key: IdempotencyKey,
    response: Response,
    db: AsyncSession = Depends(get_db),
    principal: tuple[int, set[int]] = Depends(_automation_principal),
) -> DirectRecipeRunReceipt:
    principal_id, grants = principal
    receipt = await submit_direct_recipe_run(
        db,
        principal_id=principal_id,
        recipe_id=recipe_id,
        granted_recipe_ids=grants,
        key=idempotency_key,
        inputs=payload.inputs,
    )
    response.headers["Location"] = receipt.status_url
    return receipt


@router.get("/recipes/{recipe_id}/runs/{order_id}", response_model=DirectRecipeRunStatus)
async def get_run(
    recipe_id: RecordID,
    order_id: RecordID,
    db: AsyncSession = Depends(get_db),
    principal: tuple[int, set[int]] = Depends(_automation_principal),
) -> DirectRecipeRunStatus:
    return await read_direct_recipe_run(
        db, principal_id=principal[0], recipe_id=recipe_id, order_id=order_id
    )
