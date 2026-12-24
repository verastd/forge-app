"""Private Studio HTTP and outbox process for the Meadowbrook staging deployment."""

import asyncio
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI

from forge_api import creator_connector
from forge_api.http_errors import install_error_handlers
from forge_api.routers import studio
from forge_api.services import studio_validation
from forge_api.services.state import PATH_ENV


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    if not Path(os.environ.get(PATH_ENV, "")).is_absolute():
        raise RuntimeError(f"Set {PATH_ENV} to an absolute file path on the staging volume")
    dispatcher = asyncio.create_task(studio_validation.run(), name="studio-validation")
    try:
        yield
    finally:
        dispatcher.cancel()
        with suppress(asyncio.CancelledError):
            await dispatcher


app = FastAPI(lifespan=lifespan, openapi_url=None, docs_url=None, redoc_url=None)
install_error_handlers(app)
app.include_router(studio.router)
creator_connector.install(app)
