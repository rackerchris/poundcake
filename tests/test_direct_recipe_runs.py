"""Tests for scoped submission and the direct-order planning boundary."""

import asyncio
import json
import os
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from httpx import ASGITransport, AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from api.api import auth, orders, recipes
from api.api.cook import _advance_dish
from api.api.expediter import _prior_bakery_ticket_id
from api.core.config import get_settings
from api.core.database import Base, get_db
from api.main import app
from api.models.models import DirectRecipeRun, Dish, DishIngredient, Ingredient, Order, Recipe
from api.models.models import RecipeIngredient, ServicePlugin
from api.schemas.schemas import OrderUpdate
from api.plugins.contract import ServicePluginContractError
from api.services import adapter_runtime
from api.services.auth_service import AuthContext, _service_allowed_path
from api.services.direct_recipe_inputs import resolve_input_template_defaults, validate_input_schema
from api.services.dish_planner import build_step_payload
from api.services.plugin_bootstrap import (
    _internal_hmac_key_id,
    _register_internal_service_plugins,
    bootstrap_service_identities,
    direct_recipe_client_credential,
)
from api.services.service_identity import internal_hmac_credential_for_key
from api.services.workflow_repo_sync import direct_recipe_input_schema
from shared.internal_hmac import build_internal_hmac_headers

INPUT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["target", "confirm"],
    "properties": {
        "target": {"type": "string"},
        "confirm": {"type": "boolean"},
        "options": {"type": "object"},
    },
}
OWNER = "recipe-automation-owner"
OTHER = "recipe-automation-other"


def test_direct_inputs_are_declared_and_keep_json_types() -> None:
    validate_input_schema(INPUT_SCHEMA)
    step = RecipeIngredient(
        ingredient=Ingredient(),
        service_payload={
            "confirm": "{{ run.inputs.confirm | default true }}",
            "target": '{{ run.inputs.target | default "default-target" }}',
            "options": '{{ run.inputs.options | default {"marker": "}}"} }}',
        },
    )
    defaults, uses_inputs = resolve_input_template_defaults(step.service_payload, INPUT_SCHEMA)
    assert uses_inputs
    assert defaults == {"confirm": True, "target": "default-target", "options": {"marker": "}}"}}
    assert build_step_payload(step, run_inputs={"confirm": False, "target": "server"}) == {
        "confirm": False,
        "target": "server",
        "options": {"marker": "}}"},
    }
    for order_type in ("webhook_alert", "scheduled_task"):
        order = Order(raw_data={"order_type": order_type})
        assert build_step_payload(step, order=order, input_schema=INPUT_SCHEMA) == defaults
    with pytest.raises(ServicePluginContractError, match="undeclared"):
        resolve_input_template_defaults({"value": "{{ run.inputs.typo }}"}, INPUT_SCHEMA)
    with pytest.raises(ServicePluginContractError, match="requires a JSON default"):
        resolve_input_template_defaults({"value": "{{ run.inputs.target }}"}, INPUT_SCHEMA)
    assert resolve_input_template_defaults("{{ run.inputs_other }}", None) == (
        "{{ run.inputs_other }}",
        False,
    )
    with pytest.raises(ServicePluginContractError, match="local JSON pointers"):
        validate_input_schema(
            {**INPUT_SCHEMA, "properties": {"target": {"$ref": "https://example.com/schema"}}}
        )
    with pytest.raises(ServicePluginContractError, match="unavailable"):
        build_step_payload(
            RecipeIngredient(
                ingredient=Ingredient(), service_payload={"v": "{{ run.inputs.target }}"}
            ),
            run_inputs={},
        )
    validate_input_schema(
        {
            **INPUT_SCHEMA,
            "$defs": {"target": {"type": "string"}},
            "properties": {
                "target": {"$ref": "#/$defs/target"},
                "options": {"type": "object", "default": {"$ref": "literal payload field"}},
            },
        }
    )
    with pytest.raises(ServicePluginContractError, match="declared schema"):
        validate_input_schema(
            {
                **INPUT_SCHEMA,
                "default": {"type": "number"},
                "properties": {"target": {"$ref": "#/default"}},
            }
        )


def test_direct_recipe_authoring_validates_static_fields_and_defaults() -> None:
    ingredient = Ingredient(
        payload_schema={
            "type": "object",
            "properties": {"v": {"type": "string"}, "fixed": {"type": "boolean"}},
        },
    )
    spec = {
        "ingredient_id": 1,
        "service_payload_from_order": True,
        "service_payload": {
            "v": '{{ run.inputs.target | default "fallback" }}',
            "fixed": "invalid",
        },
    }
    with pytest.raises(HTTPException, match="service_payload.*fixed"):
        recipes._validate_service_payloads(
            {1: ingredient}, step_specs=[spec], input_schema=INPUT_SCHEMA
        )
    spec["service_payload"] = {"v": "{{ run.inputs.target | default false }}", "fixed": True}
    with pytest.raises(HTTPException, match="service_payload.*v"):
        recipes._validate_service_payloads(
            {1: ingredient}, step_specs=[spec], input_schema=INPUT_SCHEMA
        )


def test_direct_recipe_authoring_rejects_input_to_managed_communication() -> None:
    recipe = Recipe(
        name="User recipe", direct_execution={"enabled": True, "input_schema": INPUT_SCHEMA}
    )
    with pytest.raises(HTTPException, match="Managed communications"):
        recipes._validate_direct_execution(
            recipe,
            visible_specs=[],
            comm_specs=[
                {
                    "run_phase": "firing",
                    "run_condition": "always",
                    "service_payload": {
                        "context": {
                            "provider_config": {
                                "route": '{{ run.inputs.target | default "fixed" }}'
                            }
                        },
                    },
                }
            ],
        )


@pytest.mark.parametrize(
    "description",
    [
        "[managed-by:managed-by:poundcake-genestack-monitoring] Imported recipe",
        "[managed-comms:global] Global communications",
        "[managed-comms:fallback] Fallback communications",
    ],
)
def test_platform_owned_recipes_cannot_opt_in_by_description(description: str) -> None:
    recipe = Recipe(
        name="Imported workflow",
        description=description,
        enabled=True,
        deleted=False,
        direct_execution={"enabled": True, "input_schema": INPUT_SCHEMA},
    )
    assert direct_recipe_input_schema(recipe) is None
    visible_specs = [{"run_phase": "firing", "run_condition": "always"}]
    with pytest.raises(HTTPException, match="Platform-managed recipes cannot opt in"):
        recipes._validate_direct_execution(recipe, visible_specs=visible_specs, comm_specs=[])

    recipe.description = "Ordinary workflow"
    with pytest.raises(HTTPException, match="Platform-managed recipes cannot opt in"):
        recipes._validate_direct_execution(
            recipe, visible_specs=visible_specs, comm_specs=[], was_platform_managed=True
        )


def test_automation_routes_are_isolated_from_worker_and_editor_permissions(monkeypatch) -> None:
    monkeypatch.setattr(get_settings(), "direct_recipe_clients", {OWNER: {1}})
    submission = "/api/v1/recipes/1/runs"
    status = f"{submission}/2"
    assert _service_allowed_path(OWNER, submission, "POST")
    assert _service_allowed_path(OWNER, status, "GET")
    for service in ("dishwasher", "prep-chef", "timer", "expediter-runner", "dummy", OTHER):
        assert not _service_allowed_path(service, submission, "POST")
        assert not _service_allowed_path(service, status, "GET")
    for method, path in [
        ("GET", "/api/v1/orders"),
        ("POST", "/api/v1/cook/orders/1"),
        ("PUT", "/api/v1/recipes/1"),
        ("POST", status),
    ]:
        assert not _service_allowed_path(OWNER, path, method)


@pytest.fixture
async def direct_database(monkeypatch):
    url = os.getenv("POUNDCAKE_DIRECT_TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set POUNDCAKE_DIRECT_TEST_DATABASE_URL to a fresh disposable MariaDB database")
    engine = create_async_engine(url, hide_parameters=True)
    sessions = async_sessionmaker(engine, expire_on_commit=False, autoflush=False)
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    settings = get_settings()
    monkeypatch.setattr(settings, "auth_enabled", True)
    monkeypatch.setattr(settings, "direct_recipe_clients", {OWNER: set(), OTHER: set()})
    monkeypatch.setenv("POUNDCAKE_SERVICE_IDENTITY_CREDENTIAL_ENCRYPTION_KEY", uuid4().hex)
    monkeypatch.setattr(auth, "auth_verifier_db_session", sessions)

    async def get_test_session():
        async with sessions() as session:
            yield session

    app.dependency_overrides[get_db] = get_test_session
    try:
        async with sessions() as session:
            async with session.begin():
                await _register_internal_service_plugins(session)
            await bootstrap_service_identities(session)
        yield sessions
    finally:
        app.dependency_overrides.pop(get_db)
        await engine.dispose()


async def test_direct_recipe_runs_through_database_and_cook(direct_database, monkeypatch) -> None:
    sessions = direct_database
    suffix = uuid4().hex
    original_name = f"Direct utility {suffix}"
    async with sessions.begin() as session:
        recipe = Recipe(
            name=original_name,
            clear_timeout_sec=5,
            direct_execution={"enabled": True, "input_schema": INPUT_SCHEMA},
        )
        ingredient = Ingredient(
            service_type="dummy",
            service_exec="sleep",
            task_key_template=f"direct-{suffix}",
            default_expected_secs=1,
            payload_schema={
                "type": "object",
                "properties": {"target": {"type": "string"}, "confirm": {"type": "boolean"}},
                "required": ["target", "confirm"],
            },
        )
        session.add_all([recipe, ingredient])
        await session.flush()
        recipe_id = recipe.id
        session.add_all(
            [
                RecipeIngredient(
                    recipe_id=recipe_id,
                    ingredient_id=ingredient.id,
                    run_phase="firing",
                    service_payload={
                        "target": '{{ run.inputs.target | default "default-target" }}',
                        "confirm": "{{ run.inputs.confirm | default true }}",
                    },
                ),
                RecipeIngredient(
                    recipe_id=recipe_id,
                    ingredient_id=ingredient.id,
                    run_phase="resolving",
                    step_order=2,
                ),
            ]
        )
        owner = await direct_recipe_client_credential(session, OWNER)
        other = await direct_recipe_client_credential(session, OTHER)
        key_id = _internal_hmac_key_id("prep-chef")
        prep = await internal_hmac_credential_for_key(session, key_id)
        assert prep
        prep_credentials = {"hmac_key_id": key_id, "hmac_secret": prep.secret}
        key_id = _internal_hmac_key_id("dishwasher")
        dishwasher = await internal_hmac_credential_for_key(session, key_id)
        assert dishwasher
        dishwasher_credentials = {"hmac_key_id": key_id, "hmac_secret": dishwasher.secret}

    settings = get_settings()
    settings.direct_recipe_clients[OWNER] = {recipe_id}
    path = f"/api/v1/recipes/{recipe_id}/runs"
    private_value = f"private-{suffix}"
    body = {"inputs": {"target": private_value, "confirm": False, "options": {"b": 1, "a": 2}}}
    reordered = {"inputs": {"options": {"a": 2, "b": 1}, "confirm": False, "target": private_value}}
    key = f"idempotency-{suffix}"

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

        async def signed(method, route, credentials, payload=None, *, key=None, nonce=None):
            content = b"" if payload is None else json.dumps(payload).encode()
            headers = build_internal_hmac_headers(
                key_id=credentials["hmac_key_id"],
                secret=credentials["hmac_secret"],
                method=method,
                url_or_path=route,
                body=content,
                nonce=nonce,
                idempotency_key=key,
            )
            if payload is not None:
                headers["Content-Type"] = "application/json"
            return await client.request(method, route, content=content, headers=headers)

        assert (await client.post(path, headers={"Accept": "text/html"})).status_code == 401
        assert (await client.get(f"{path}/1", headers={"Accept": "text/html"})).status_code == 401
        human_admin = AuthContext(
            provider="local",
            subject_id="admin",
            username="admin",
            display_name="Admin",
            groups=[],
            role="admin",
            principal_type="user",
            is_superuser=True,
            permissions=[],
        )

        async def rehydrate_human(_db, token):
            assert token == "test-human-session"
            return human_admin, None

        with monkeypatch.context() as human:
            human.setattr(auth, "rehydrate_session_context", rehydrate_human)
            human_headers = {"Cookie": "session_token=test-human-session"}
            assert (
                await client.post(
                    path, json=body, headers={**human_headers, "Idempotency-Key": key}
                )
            ).status_code == 403
            assert (await client.get(f"{path}/1", headers=human_headers)).status_code == 403
        assert (
            await signed("POST", path, dishwasher_credentials, body, key=key)
        ).status_code == 403
        assert (await signed("POST", path, other, body, key=key)).status_code == 403
        content = json.dumps(body).encode()
        signed_headers = build_internal_hmac_headers(
            key_id=owner["hmac_key_id"],
            secret=owner["hmac_secret"],
            method="POST",
            url_or_path=path,
            body=content,
            idempotency_key=key,
        )
        signed_headers["Content-Type"] = "application/json"
        for headers in (
            {**signed_headers, "Idempotency-Key": f"{key}-changed"},
            [(name, value) for name, value in signed_headers.items() if name != "Idempotency-Key"],
            [*signed_headers.items(), ("Idempotency-Key", key)],
        ):
            assert (await client.post(path, content=content, headers=headers)).status_code == 401
        generic_order = {
            "req_id": suffix,
            "fingerprint": suffix,
            "alert_group_name": original_name,
            "alert_status": "firing",
            "labels": {},
            "starts_at": datetime.now(timezone.utc).isoformat(),
            "raw_data": {"order_type": "direct_recipe"},
        }
        assert (
            await signed("POST", "/api/v1/orders", dishwasher_credentials, generic_order)
        ).status_code == 400
        generic_order["raw_data"]["order_type"] = "manual"
        legacy = await signed("POST", "/api/v1/orders", dishwasher_credentials, generic_order)
        assert legacy.status_code == 201, legacy.text
        legacy_id = legacy.json()["id"]
        invalid = await signed("POST", path, owner, {"inputs": {"target": private_value}}, key=key)
        assert invalid.status_code == 422
        assert private_value not in invalid.text
        assert (await signed("POST", path, owner, body)).status_code == 422
        monkeypatch.setattr(settings, "auth_enabled", False)
        assert (await signed("POST", path, owner, body, key=key)).status_code == 403
        assert (await signed("GET", f"{path}/1", owner)).status_code == 403
        monkeypatch.setattr(settings, "auth_enabled", True)
        async with sessions() as session:
            assert await session.scalar(select(func.count()).select_from(DirectRecipeRun)) == 0

        receipt, retry = await asyncio.gather(
            signed("POST", path, owner, body, key=key),
            signed("POST", path, owner, reordered, key=key),
        )
        assert receipt.status_code == retry.status_code == 202, (receipt.text, retry.text)
        assert receipt.json() == retry.json()
        run_url = receipt.headers["location"]
        order_id = receipt.json()["order_id"]
        assert run_url == f"{path}/{order_id}"
        assert (await signed("GET", run_url, owner)).json()["state"] == "queued"
        assert (await signed("GET", run_url, other)).status_code == 404
        wrong_url = f"/api/v1/recipes/{recipe_id + 1}/runs/{order_id}"
        assert (await signed("GET", wrong_url, owner)).status_code == 404
        assert (await signed("GET", f"/api/v1/orders/{order_id}", owner)).status_code == 403
        different = {"inputs": {**body["inputs"], "confirm": True}}
        assert (await signed("POST", path, owner, different, key=key)).status_code == 409
        assert (
            await signed("POST", wrong_url.rsplit("/", 1)[0], owner, body, key=key)
        ).status_code == 409
        nonce = uuid4().hex
        assert (await signed("POST", path, owner, body, key=key, nonce=nonce)).status_code == 202
        assert (await signed("POST", path, owner, body, key=key, nonce=nonce)).status_code == 401
        async with sessions.begin() as session:
            assert await session.scalar(select(func.count()).select_from(Order)) == 2
            assert await session.scalar(select(func.count()).select_from(DirectRecipeRun)) == 1
            selected = await session.get(Recipe, recipe_id)
            selected.name = f"Renamed {suffix}"
            await session.flush()
            session.add(Recipe(name=original_name))
            rotated_owner = await direct_recipe_client_credential(session, OWNER, rotate=True)
        assert owner["hmac_secret"] != rotated_owner["hmac_secret"]
        assert (await signed("GET", run_url, owner)).status_code == 401
        owner = rotated_owner

        queued = await signed("GET", "/api/v1/orders?processing_status=new", prep_credentials)
        assert order_id in {item["id"] for item in queued.json()}
        response = await signed("POST", f"/api/v1/cook/orders/{order_id}", prep_credentials)
        assert response.status_code == 200, response.text
        assert response.json()["recipe_name"] == f"Renamed {suffix}"
        assert response.json()["recipe_id"] == recipe_id
        assert (await signed("GET", run_url, owner)).json()["state"] == "running"
        dish_id = response.json()["dish_id"]
        async with sessions.begin() as session:
            dish = await session.get(Dish, dish_id)
            assert dish.run_phase == "firing"
            rows = (
                await session.scalars(
                    select(DishIngredient).where(DishIngredient.dish_id == dish_id)
                )
            ).all()
            assert len(rows) == 1
            assert rows[0].service_payload == {"target": private_value, "confirm": False}
            rows[0].service_exec_status = "canceled"
            rows[0].service_exec_actual_outcome = {
                "status": private_value,
                "message": private_value,
                "result_summary": {"target": private_value},
            }
            rows[0].service_exec_error = private_value
            rows[0].service_exec_id = private_value
            rows[0].service_type = "bakery"
            rows[0].service_exec_actual_outcome["context_updates"] = {
                "bakery_comms_id": private_value
            }
            direct = await session.get(Order, order_id)
            manual = await session.get(Order, legacy_id)
            manual.fingerprint = direct.fingerprint
            direct_req_id = direct.req_id
        async with sessions() as session:
            await _advance_dish(dish_id=dish_id, req_id="test-complete", db=session)
        async with sessions() as session:
            assert await _prior_bakery_ticket_id(db=session, order_id=legacy_id) is None
        monkeypatch.setattr(adapter_runtime, "app_database_session", lambda *_: sessions())
        context = await adapter_runtime.get_bakery_ticket_context(
            order_id=order_id,
            req_id=direct_req_id,
            bakery_ticket_id=None,
            limit=10,
        )
        assert context["orders"] == context["ingredients"] == context["dishes"] == []
        status = await signed("GET", run_url, owner)
        assert status.json()["state"] == "canceled"
        assert status.json()["error_code"] == "execution_canceled"
        assert status.json()["finished_at"]
        assert private_value not in status.text and key not in status.text

        settings.direct_recipe_clients[OWNER].clear()
        assert (await signed("GET", run_url, owner)).status_code == 200
        assert (await signed("POST", path, owner, body, key=key)).json() == receipt.json()
        assert (await signed("POST", path, owner, body, key=f"{key}-new")).status_code == 403
        monkeypatch.setattr(settings, "auth_enabled", False)
        timeline = await client.get(f"/api/v1/orders/{order_id}/timeline")
        assert timeline.status_code == 200
        assert timeline.json()["order"]["raw_data"] == {"order_type": "direct_recipe"}
        assert private_value not in timeline.text and key not in timeline.text
        for path_suffix in (
            f"/dishes/{dish_id}/ingredient-status",
            f"/dishes/{dish_id}/ingredient-history",
            f"/dishes/{dish_id}/ingredients",
            f"/orders/{order_id}/execution-history",
        ):
            report = await client.get(f"/api/v1{path_suffix}")
            assert report.status_code == 200, report.text
            assert len(report.json()) == 1 and private_value not in report.text
        assert (
            await client.put(f"/api/v1/orders/{order_id}", json={"alert_status": "resolved"})
        ).status_code == 403
        async with sessions() as session:
            with pytest.raises(HTTPException) as rejected:
                await orders.update_order(
                    request=SimpleNamespace(state=SimpleNamespace(req_id="test")),
                    order_id=order_id,
                    payload=OrderUpdate(alert_status="resolved"),
                    db=session,
                    _context=None,
                )
        assert rejected.value.status_code == 400
        async with sessions() as session:
            with pytest.raises(HTTPException, match="Direct orders cannot be changed here"):
                await orders.update_order(
                    request=SimpleNamespace(state=SimpleNamespace(req_id="test")),
                    order_id=legacy_id,
                    payload=OrderUpdate.model_validate(
                        {"raw_data": {"order_type": "direct_recipe"}}
                    ),
                    db=session,
                    _context=None,
                )
        monkeypatch.setattr(settings, "auth_enabled", True)

        settings.direct_recipe_clients[OWNER].add(recipe_id)
        later = await signed("POST", path, owner, body, key=f"{key}-later")
        assert later.status_code == 202
        async with sessions.begin() as session:
            (await session.get(Recipe, recipe_id)).name = "PCM-POLICY-GLOBAL"
        assert (await signed("POST", path, owner, body, key=f"{key}-managed")).status_code == 409
        failed_id = later.json()["order_id"]
        skipped = await signed("POST", f"/api/v1/cook/orders/{failed_id}", prep_credentials)
        assert skipped.json()["reason"] == "recipe_unavailable"
        failed = await signed("GET", later.headers["location"], owner)
        assert failed.json()["state"] == "errored"
        assert failed.json()["error_code"] == "recipe_unavailable"
        async with sessions.begin() as session:
            assert (
                await session.scalar(
                    select(func.count()).select_from(Dish).where(Dish.order_id == failed_id)
                )
                == 0
            )
            plugin = await session.scalar(
                select(ServicePlugin).where(ServicePlugin.service_type == OWNER)
            )
            plugin.enabled = False
        assert (await signed("GET", run_url, owner)).status_code == 401
