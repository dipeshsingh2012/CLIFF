"""CLIFF Database Engine & Initialization.

Manages Neon Serverless PostgreSQL connection pooling, schema migrations via SQLModel
metadata, and idempotent default candidate profile seeding.
"""

import os
import re
import logging
from pathlib import Path
from typing import Generator
from dotenv import load_dotenv
from sqlalchemy import inspect as sa_inspect, text
from sqlmodel import SQLModel, create_engine, Session, select
from models import (
    DraftGenerationLog,
    Job,
    JobIntelligence,
    JobLearningModule,
    JobMatchCache,
    ResumeUploadTask,
    SavedSkillBacklog,
    TailoredResume,
    UserProfile,
)

# Load backend/.env if present
load_dotenv(Path(__file__).resolve().parent / ".env")

logger = logging.getLogger("cliff.database")

DB_USER = os.getenv("DB_USER", "cliff_app")
DB_PASSWORD = os.getenv("DB_PASSWORD", "")
DB_NAME = os.getenv("DB_NAME", "cliff")
DB_HOST = os.getenv("DB_HOST", "localhost")
DB_PORT = os.getenv("DB_PORT", "5432")


def _mask_db_url(url: str) -> str:
    """Masks database passwords in connection URLs to prevent credential leakage in logs."""
    return re.sub(r":([^:@]+)@", r":****@", url)


# Resolve connection URL (Neon Serverless PostgreSQL / DATABASE_URL primary)
if os.getenv("DATABASE_URL"):
    raw_url = os.environ["DATABASE_URL"].strip()
    if raw_url.startswith("postgres://"):
        DATABASE_URL = raw_url.replace("postgres://", "postgresql+psycopg2://", 1)
    elif raw_url.startswith("postgresql://"):
        DATABASE_URL = raw_url.replace("postgresql://", "postgresql+psycopg2://", 1)
    else:
        DATABASE_URL = raw_url
    logger.info(f"Connecting to database using configured DATABASE_URL: {_mask_db_url(DATABASE_URL)}")
else:
    DATABASE_URL = f"postgresql+psycopg2://{DB_USER}:{DB_PASSWORD}@{DB_HOST}:{DB_PORT}/{DB_NAME}"
    logger.info(f"Connecting to standalone PostgreSQL: host={DB_HOST}:{DB_PORT}, db={DB_NAME}")

# Engine connection pool configurations
engine_args = {
    "echo": False,
}
if "sqlite" in DATABASE_URL:
    # SQLite local test compatibility
    engine_args["connect_args"] = {"check_same_thread": False}
else:
    engine_args.update({
        "pool_size": int(os.getenv("DB_POOL_SIZE", "5")),
        "max_overflow": int(os.getenv("DB_MAX_OVERFLOW", "10")),
        "pool_pre_ping": True,  # Verify connection liveness before checkout (essential for serverless Neon)
        "pool_recycle": int(os.getenv("DB_POOL_RECYCLE", "300")),  # Recycle before idle serverless timeouts
        "connect_args": {
            "keepalives": 1,
            "keepalives_idle": 30,
            "keepalives_interval": 10,
            "keepalives_count": 3,
        },
    })

engine = create_engine(DATABASE_URL, **engine_args)


def _ensure_userprofile_columns() -> None:
    """Idempotently adds new optional JSON columns to userprofile on existing DBs."""
    try:
        inspector = sa_inspect(engine)
        if not inspector.has_table("userprofile"):
            return
        existing_cols = {col["name"] for col in inspector.get_columns("userprofile")}
        dialect = engine.dialect.name
        for col_name in ("resume_sections", "base_snapshot"):
            if col_name in existing_cols:
                continue
            with engine.begin() as conn:
                if dialect == "postgresql":
                    conn.execute(
                        text(f"ALTER TABLE userprofile ADD COLUMN IF NOT EXISTS {col_name} JSONB DEFAULT '{{}}'::jsonb;")
                    )
                else:
                    conn.execute(
                        text(f"ALTER TABLE userprofile ADD COLUMN {col_name} TEXT DEFAULT '{{}}';")
                    )
            logger.info("[Database] state=migrated table=userprofile added_column=%s dialect=%s", col_name, dialect)
    except Exception as exc:
        logger.warning("[Database] state=migration_check_skipped table=userprofile error=%s", exc)


def _ensure_tailored_resume_columns() -> None:
    """Idempotently adds optional skill_categories and copilot_threads JSON columns to tailoredresume."""
    specs = [
        ("skill_categories", "JSONB DEFAULT '[]'::jsonb", "TEXT DEFAULT '[]'"),
        ("copilot_threads", "JSONB DEFAULT '{}'::jsonb", "TEXT DEFAULT '{}'"),
    ]
    try:
        inspector = sa_inspect(engine)
        if not inspector.has_table("tailoredresume"):
            return
        existing_cols = {col["name"] for col in inspector.get_columns("tailoredresume")}
        dialect = engine.dialect.name
        for col_name, pg_type, sqlite_type in specs:
            if col_name in existing_cols:
                continue
            with engine.begin() as conn:
                if dialect == "postgresql":
                    conn.execute(
                        text(f"ALTER TABLE tailoredresume ADD COLUMN IF NOT EXISTS {col_name} {pg_type};")
                    )
                else:
                    conn.execute(
                        text(f"ALTER TABLE tailoredresume ADD COLUMN {col_name} {sqlite_type};")
                    )
            logger.info("[Database] state=migrated table=tailoredresume added_column=%s dialect=%s", col_name, dialect)
    except Exception as exc:
        logger.warning("[Database] state=migration_check_skipped table=tailoredresume error=%s", exc)


def _ensure_draft_pipeline_columns() -> None:
    """Idempotently adds optional observability & job_id columns to draft pipeline tables."""
    table_cols = {
        "jobmatchcache": [("job_id", "INTEGER", "INTEGER")],
        "draftgenerationlog": [
            ("job_id", "INTEGER", "INTEGER"),
            ("jd_source", "VARCHAR DEFAULT 'missing'", "TEXT DEFAULT 'missing'"),
            ("provider", "VARCHAR DEFAULT 'vertex_gemini'", "TEXT DEFAULT 'vertex_gemini'"),
            ("error_message", "TEXT", "TEXT"),
        ],
    }
    try:
        inspector = sa_inspect(engine)
        dialect = engine.dialect.name
        for table_name, specs in table_cols.items():
            if not inspector.has_table(table_name):
                continue
            existing = {col["name"] for col in inspector.get_columns(table_name)}
            for col_name, pg_type, sqlite_type in specs:
                if col_name in existing:
                    continue
                with engine.begin() as conn:
                    if dialect == "postgresql":
                        conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN IF NOT EXISTS {col_name} {pg_type};"))
                    else:
                        conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {sqlite_type};"))
                logger.info(
                    "[Database] state=migrated table=%s added_column=%s dialect=%s",
                    table_name,
                    col_name,
                    dialect,
                )
        if dialect == "postgresql" and inspector.has_table("draftgenerationlog"):
            with engine.begin() as conn:
                conn.execute(text("ALTER TABLE draftgenerationlog ALTER COLUMN extract_model DROP NOT NULL;"))
                conn.execute(text("ALTER TABLE draftgenerationlog ALTER COLUMN draft_model DROP NOT NULL;"))
    except Exception as exc:
        logger.warning("[Database] state=migration_check_skipped table=draft_pipeline error=%s", exc)


def _ensure_job_columns() -> None:
    """Idempotently adds optional apply_url, top_skills, and company_reviews columns to job."""
    specs = [
        ("apply_url", "VARCHAR DEFAULT ''", "TEXT DEFAULT ''"),
        ("top_skills", "JSONB DEFAULT '[]'::jsonb", "TEXT DEFAULT '[]'"),
        ("company_reviews", "JSONB DEFAULT '{}'::jsonb", "TEXT DEFAULT '{}'"),
    ]
    try:
        inspector = sa_inspect(engine)
        if not inspector.has_table("job"):
            return
        existing = {col["name"] for col in inspector.get_columns("job")}
        dialect = engine.dialect.name
        for col_name, pg_type, sqlite_type in specs:
            if col_name in existing:
                continue
            with engine.begin() as conn:
                if dialect == "postgresql":
                    conn.execute(text(f"ALTER TABLE job ADD COLUMN IF NOT EXISTS {col_name} {pg_type};"))
                else:
                    conn.execute(text(f"ALTER TABLE job ADD COLUMN {col_name} {sqlite_type};"))
            logger.info("[Database] state=migrated table=job added_column=%s dialect=%s", col_name, dialect)
    except Exception as exc:
        logger.warning("[Database] state=migration_check_skipped table=job error=%s", exc)


def create_db_and_tables():
    """Initializes database schema and ensures default user profile exists.
    
    Safe to execute on every application cold-start (idempotent).
    """
    logger.info(f"[Database] Verifying database schema on dialect='{engine.dialect.name}', driver='{engine.driver}'...")
    try:
        # Enable pgvector if permissions allow; gracefully continue if uninstalled
        try:
            with engine.connect() as conn:
                conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector;"))
                conn.commit()
                logger.info("[Database] pgvector extension verified / enabled.")
        except Exception as ve:
            logger.debug(f"[Database] pgvector extension check note: {ve}")

        table_names = list(SQLModel.metadata.tables.keys())
        logger.info(f"[Database] Creating / validating {len(table_names)} tables in metadata: {table_names}")
        SQLModel.metadata.create_all(engine)
        _ensure_userprofile_columns()
        _ensure_tailored_resume_columns()
        _ensure_draft_pipeline_columns()
        _ensure_job_columns()
        seed_default_profile_if_empty()
        logger.info("[Database] Database schema and tables verified successfully.")
    except Exception as e:
        logger.error(f"[Database] Error during database initialization: {e}", exc_info=True)


def get_session() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a transactional SQLModel database session."""
    with Session(engine) as session:
        yield session


def seed_default_profile_if_empty():
    """Seeds a baseline candidate profile if the UserProfile table is currently unpopulated."""
    with Session(engine) as session:
        existing = session.exec(select(UserProfile)).first()
        if existing:
            logger.info(f"[Database] Default profile check: found profile '{existing.full_name}' (ID: {existing.id}, {len(existing.skills or [])} skills). Seeding skipped.")
            return

        logger.info("[Database] No UserProfile found. Initializing empty candidate profile.")
        default_profile = UserProfile(
            full_name="",
            email="",
            phone="",
            linkedin_url="",
            github_url="",
            portfolio_url="",
            location="",
            master_resume_text="",
            skills=[],
            experience_blocks=[],
            resume_sections={},
            standard_answers={},
        )
        session.add(default_profile)
        session.commit()
        session.refresh(default_profile)
        logger.info("[Database] Initialized empty candidate profile: ID=%s", default_profile.id)
