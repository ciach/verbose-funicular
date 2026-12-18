from __future__ import annotations

import hmac
import time
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .config import Settings
from .journal import RequestJournal
from .models import CommandRequest, CommandResult, GarageStatus
from .service import GarageService, MockProvider, Provider
from .tuya import TuyaClient, TuyaError


def create_app(settings: Settings | None = None, provider: Provider | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    provider = provider or (MockProvider() if settings.mode == "mock" else TuyaClient(settings))
    journal = RequestJournal(settings.journal_path, settings.journal_ttl_seconds, settings.journal_max_entries)
    service = GarageService(settings, provider, journal)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            yield
        finally:
            await provider.close()
            journal.close()

    app = FastAPI(title="Garage Watch API", version="0.2.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.garage = service
    bearer = HTTPBearer(auto_error=False)

    async def authenticated(credentials: HTTPAuthorizationCredentials | None = Depends(bearer)) -> None:
        if credentials is None or not hmac.compare_digest(credentials.credentials.encode(), settings.app_token.encode()):
            raise HTTPException(401, "Authentication required.", headers={"WWW-Authenticate": "Bearer"})

    @app.middleware("http")
    async def no_cache(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request: Request, error: RequestValidationError):
        return JSONResponse(status_code=422, content={"detail": "Invalid request. Supply an allowed action, expected_mode, UUID request_id, and integer position only for set_position."})

    @app.get("/healthz")
    async def health():
        return {"status": "ok", "mode": settings.mode}

    @app.get("/api/v1/garage", response_model=GarageStatus, dependencies=[Depends(authenticated)])
    async def status(response: Response):
        started = time.monotonic()
        try:
            result = await service.status()
            response.headers["Server-Timing"] = f"garage;dur={(time.monotonic() - started) * 1000:.1f}"
            return result
        except (TuyaError, TimeoutError):
            raise HTTPException(502, "Garage status is unavailable; no fresh state is confirmed.") from None

    @app.post("/api/v1/garage/commands", response_model=CommandResult, dependencies=[Depends(authenticated)])
    async def command(request: CommandRequest):
        code, result = await service.command(request)
        return JSONResponse(status_code=code, content=result.model_dump(mode="json"))

    return app
