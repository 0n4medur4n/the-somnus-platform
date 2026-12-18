"""FastAPI application factory and Cloud Run entrypoint.

Reference Python service template (build plan §20 Phase 4, Checkpoint
4.1). Every future Python Cloud Run service (e.g. somnus-report-service)
clones this shell — see README.md for the cloning steps.

Behavioral rules (build plan §20 Phase 3, carried into Phase 4): binds
0.0.0.0, reads PORT from settings (default 8080), structured JSON logs,
correlation-ID propagation, no production stack traces. Graceful shutdown
is provided by uvicorn's default SIGTERM handling; there is no database
pool or other resource to drain yet at this checkpoint.
"""

from __future__ import annotations

from fastapi import FastAPI
from sqlalchemy.orm import sessionmaker

from morpheo.ai.factory import build_extractor
from morpheo.api.assessment import router as assessment_router
from morpheo.api.cases import router as cases_router
from morpheo.api.funnel import register_funnel_errors
from morpheo.api.funnel import router as funnel_router
from morpheo.api.health import router as health_router
from morpheo.api.kids import register_kids_errors
from morpheo.api.kids import router as kids_router
from morpheo.api.maintenance import router as maintenance_router
from morpheo.api.sources import router as sources_router
from morpheo.api.version import router as version_router
from morpheo.funnel.informe import informe_artifact, require_approved
from morpheo.funnel.locales import bundle, enabled_locales
from morpheo.infrastructure.correlation import CorrelationIdMiddleware
from morpheo.infrastructure.db import create_engine_from_url
from morpheo.infrastructure.errors import register_exception_handlers
from morpheo.infrastructure.logging import configure_logging
from morpheo.instruments.definitions import load_registry
from morpheo.kids.artifact import kids_v06_artifact
from morpheo.settings.config import Settings, load_settings


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    if settings.kids_funnel_enabled and settings.use_kids_v06:
        kids_v06_artifact()
    configure_logging(
        service=settings.service_name,
        env=settings.env,
        version=settings.service_version,
        level=settings.log_level,
    )

    app = FastAPI(
        title="The Somnus — Morpheo Service",
        description="Assessment and orientation service. Deterministic rules only (§15).",
        version=settings.service_version,
        docs_url="/docs",
    )
    app.state.settings = settings
    app.state.env = settings.env

    # Lazy engine (no connection until the first query, build plan §2 cost
    # policy): the assessment endpoints get a per-request session from this.
    engine = create_engine_from_url(settings.database_url)
    app.state.engine = engine
    app.state.session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    # The validated instruments' official files, checked word for word now: a
    # wrong file stops the service instead of reaching a person (D-34).
    app.state.instruments = load_registry(settings)
    # The AI of v0.2 p. 14, or None (flag off / no key): the interview then asks
    # every question.
    app.state.ai = build_extractor(settings)
    # The one-page report: only with REPORT_V3_ENABLED, and only a signed one.
    app.state.informe = require_approved(informe_artifact()) if settings.report_v3_enabled else None
    # The languages an interview may be held in, each loaded and checked now: an
    # overlay that leaves a text out stops the service instead of reaching a person.
    app.state.funnel_locales = enabled_locales(settings.funnel_locales)
    for locale in app.state.funnel_locales:
        bundle(locale)

    app.add_middleware(CorrelationIdMiddleware)
    register_exception_handlers(app)
    register_funnel_errors(app)
    register_kids_errors(app)

    app.include_router(health_router)
    app.include_router(version_router)
    app.include_router(assessment_router)
    app.include_router(funnel_router)
    app.include_router(kids_router)
    app.include_router(cases_router)
    app.include_router(sources_router)
    app.include_router(maintenance_router)

    return app


app = create_app()


def run() -> None:  # pragma: no cover - exercised via Docker/Cloud Run, not unit tests
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=app.state.settings.port, log_config=None)


if __name__ == "__main__":  # pragma: no cover
    run()
