"""Initialize startup internal service identities."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
from pathlib import Path

from api.core.database import SessionLocal, engine
from api.core.logging import get_logger, setup_logging
from api.services.plugin_bootstrap import (
    PluginBootstrapError,
    bootstrap_service_identities,
    direct_recipe_client_credential,
)

setup_logging()
logger = get_logger(__name__)


async def main() -> None:
    """Run startup service-identity initialization."""
    async with SessionLocal() as db:
        stats = await bootstrap_service_identities(db)
    logger.info(
        "Service identity startup initialization complete",
        extra={"req_id": "SYSTEM-PLUGIN-BOOTSTRAP", "stats": stats},
    )
    await engine.dispose()


async def export_client(service_type: str, output: Path, *, rotate: bool) -> None:
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "w") as handle:
            async with SessionLocal() as db, db.begin():
                credential = await direct_recipe_client_credential(db, service_type, rotate=rotate)
                json.dump(credential, handle)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
    except Exception:
        output.unlink()
        raise
    finally:
        await engine.dispose()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--export-client")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--rotate", action="store_true")
    args = parser.parse_args()
    if args.export_client:
        if args.output is None:
            parser.error("--export-client requires --output")
        try:
            asyncio.run(export_client(args.export_client, args.output, rotate=args.rotate))
        except (PluginBootstrapError, OSError) as exc:
            parser.exit(1, f"{exc}\n")
    elif args.output or args.rotate:
        parser.error("--output and --rotate require --export-client")
    else:
        asyncio.run(main())
