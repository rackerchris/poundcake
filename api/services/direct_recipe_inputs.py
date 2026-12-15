"""Validation and typed template references for direct recipe inputs."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import unquote

from jsonschema import Draft202012Validator
from referencing import Registry
from referencing.exceptions import Unresolvable

from api.plugins.contract import ServicePluginContractError, validate_payload_schema

_TEMPLATE_RE = re.compile(r"\{\{\s*([^}]+?)\s*\}\}")
_RUN_INPUT_RE = re.compile(
    r"run\.inputs\.([^\s.|{}]+(?:\.[^\s.|{}]+)*)(?:\s*\|\s*default\s+(.+))?", re.S
)
_DEFAULT_START_RE = re.compile(r"\{\{\s*run\.inputs\.[^\s|{}]+\s*\|\s*default\s+")
_TEMPLATE_END_RE = re.compile(r"\s*\}\}")
_JSON_DECODER = json.JSONDecoder()
_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema"
_SCHEMA_FIELDS = (
    "additionalProperties",
    "contains",
    "contentSchema",
    "else",
    "if",
    "items",
    "not",
    "propertyNames",
    "then",
    "unevaluatedItems",
    "unevaluatedProperties",
)
_SCHEMA_MAPS = ("$defs", "properties", "patternProperties", "dependentSchemas")
_SCHEMA_ARRAYS = ("allOf", "anyOf", "oneOf", "prefixItems")
MISSING = object()


def _local_reference(schema: dict, reference: str) -> Any:
    reference = unquote(reference)
    if reference == "#":
        return schema
    if not reference.startswith("#/"):
        raise ServicePluginContractError("Input schema references must be local JSON pointers")
    target: Any = schema
    try:
        for part in reference[2:].split("/"):
            key = part.replace("~1", "/").replace("~0", "~")
            target = target[int(key)] if isinstance(target, list) else target[key]
    except (TypeError, ValueError, KeyError, IndexError) as exc:
        raise ServicePluginContractError("Input schema reference cannot be resolved") from exc
    if not isinstance(target, (dict, bool)):
        raise ServicePluginContractError("Input schema reference must point to a schema")
    return target


def validate_input_schema(schema: dict) -> None:
    validate_payload_schema(schema)
    if schema.get("type") != "object" or schema.get("additionalProperties") is not False:
        raise ServicePluginContractError(
            "input_schema must be an object with additionalProperties false"
        )
    if "patternProperties" in schema:
        raise ServicePluginContractError("Declare top-level input names in properties")

    nodes = set()
    references = []

    def check_references(value: Any, *, root: bool = False) -> None:
        if isinstance(value, (dict, bool)):
            nodes.add(id(value))
        if not isinstance(value, dict):
            return
        if value.keys() & {"$id", "$dynamicRef", "$recursiveRef"} or (
            "$schema" in value and (not root or value["$schema"] != _SCHEMA_DIALECT)
        ):
            raise ServicePluginContractError(
                "Input schemas use Draft 2020-12 and local JSON pointers"
            )
        if "$ref" in value:
            references.append(value["$ref"])
        try:
            if "pattern" in value:
                re.compile(value["pattern"])
            for pattern in value.get("patternProperties", {}):
                re.compile(pattern)
        except re.error as exc:
            raise ServicePluginContractError("Invalid regular expression in input schema") from exc
        for field in _SCHEMA_FIELDS:
            check_references(value.get(field))
        for field in _SCHEMA_MAPS:
            for child in value.get(field, {}).values():
                check_references(child)
        for field in _SCHEMA_ARRAYS:
            for child in value.get(field, []):
                check_references(child)

    check_references(schema, root=True)
    if any(id(_local_reference(schema, reference)) not in nodes for reference in references):
        raise ServicePluginContractError("Input schema reference must point to a declared schema")


def validate_run_inputs(inputs: dict, schema: dict) -> None:
    try:
        valid = Draft202012Validator(schema, registry=Registry()).is_valid(inputs)
    except (Unresolvable, RecursionError, re.error) as exc:
        raise ServicePluginContractError("Recipe input schema cannot be evaluated") from exc
    if not valid:
        raise ServicePluginContractError("Inputs do not match the recipe's input schema")


def uses_run_input(expression: str) -> bool:
    expression = expression.strip()
    return expression == "run.inputs" or expression.startswith("run.inputs.")


def template_references(
    value: str, *, allow_run_inputs: bool = True
) -> Iterator[tuple[int, int, str]]:
    """Yield template spans without mistaking JSON in a direct default for delimiters."""
    if not allow_run_inputs:
        for match in _TEMPLATE_RE.finditer(value):
            yield match.start(), match.end(), match.group(1).strip()
        return
    offset = 0
    while (start := value.find("{{", offset)) != -1:
        default = _DEFAULT_START_RE.match(value, start)
        if default:
            try:
                _, json_end = _JSON_DECODER.raw_decode(value, default.end())
            except ValueError as exc:
                raise ServicePluginContractError(
                    "A run.inputs default must be a JSON value"
                ) from exc
            end = _TEMPLATE_END_RE.match(value, json_end)
            if end is None:
                raise ServicePluginContractError("Invalid run.inputs reference")
            offset = end.end()
            yield start, offset, value[start + 2 : json_end].strip()
            continue
        match = _TEMPLATE_RE.match(value, start)
        if match:
            offset = match.end()
            yield start, offset, match.group(1).strip()
        elif uses_run_input(value[start + 2 :]):
            raise ServicePluginContractError("Invalid run.inputs reference")
        else:
            offset = start + 2


def _parse_reference(expression: str) -> tuple[list[str], Any]:
    match = _RUN_INPUT_RE.fullmatch(expression)
    if match is None:
        raise ServicePluginContractError("Invalid run.inputs reference")
    path, default = match.groups()
    try:
        fallback = MISSING if default is None else json.loads(default)
        if fallback is not MISSING:
            json.dumps(fallback, allow_nan=False)
    except (ValueError, RecursionError) as exc:
        raise ServicePluginContractError("A run.inputs default must be a JSON value") from exc
    return path.split("."), fallback


def resolve_run_input(expression: str, inputs: dict | None) -> Any:
    path, fallback = _parse_reference(expression)
    value: Any = MISSING if inputs is None else inputs
    for name in path:
        value = value.get(name, MISSING) if isinstance(value, dict) else MISSING
    if value is not MISSING:
        return value
    if fallback is not MISSING:
        return fallback
    raise ServicePluginContractError("A recipe payload references an unavailable run input")


def resolve_input_template_defaults(value: Any, schema: dict | None) -> tuple[Any, bool]:
    """Validate direct input references and resolve their defaults for recipe authoring."""
    if isinstance(value, dict):
        resolved = {
            key: resolve_input_template_defaults(item, schema) for key, item in value.items()
        }
        return {key: item for key, (item, _) in resolved.items()}, any(
            found for _, found in resolved.values()
        )
    if isinstance(value, list):
        resolved_list = [resolve_input_template_defaults(item, schema) for item in value]
        return [item for item, _ in resolved_list], any(found for _, found in resolved_list)
    if not isinstance(value, str):
        return value, False
    pieces = []
    offset = 0
    for start, end, expression in template_references(value):
        if not uses_run_input(expression):
            continue
        path, fallback = _parse_reference(expression)
        node: Any = schema
        for name in path:
            if isinstance(node, dict) and "$ref" in node:
                node = _local_reference(schema or {}, node["$ref"])
            node = node.get("properties", {}).get(name) if isinstance(node, dict) else None
            if node is None:
                raise ServicePluginContractError(
                    "Recipe payload references an undeclared run input"
                )
        if fallback is MISSING:
            raise ServicePluginContractError("A run.inputs reference requires a JSON default")
        if offset == 0 and not value[:start].strip() and not value[end:].strip():
            return fallback, True
        pieces.extend((value[offset:start], "" if fallback is None else str(fallback)))
        offset = end
    if not pieces:
        return value, False
    pieces.append(value[offset:])
    return "".join(pieces), True
