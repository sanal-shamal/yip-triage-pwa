import os
import sqlite3
from pathlib import Path
from datetime import datetime, timezone
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(title="YIP 9.0 Triage API")

allowed_origins_env = os.getenv(
    "ALLOWED_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000",
)
allowed_origins = [
    origin.strip() for origin in allowed_origins_env.split(",") if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
DB_PATH = Path(__file__).resolve().parent / "triage.db"


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_db() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS triage_items (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                category TEXT NOT NULL,
                urgency TEXT NOT NULL,
                priority TEXT NOT NULL,
                routing TEXT NOT NULL,
                next_step TEXT NOT NULL,
                created_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open'
            )
            """
        )
        conn.commit()


init_db()


class TriageRequest(BaseModel):
    title: str = Field(..., min_length=2, max_length=120)
    category: str = Field(default="general")
    urgency: str = Field(default="medium")


class TriageRecord(BaseModel):
    id: int
    title: str
    category: str
    urgency: str
    priority: str
    routing: str
    next_step: str
    created_at: str
    status: str = Field(default="open")


def evaluate_triage(req: TriageRequest) -> tuple[str, str, str]:
    urgency = req.urgency.lower().strip()
    if urgency == "high":
        return "P1", "Immediate Lead Review", "Assign to triage lead and confirm owner within 15 minutes."
    if urgency == "low":
        return "P3", "Backlog / Batch", "Log for next scheduled review window."
    return "P2", "Active Queue", "Verify scope and assign to a working track today."


@app.get("/health")
def health():
    return {"status": "ok"}


def _row_to_record(row: sqlite3.Row) -> TriageRecord:
    return TriageRecord(
        id=row["id"],
        title=row["title"],
        category=row["category"],
        urgency=row["urgency"],
        priority=row["priority"],
        routing=row["routing"],
        next_step=row["next_step"],
        created_at=row["created_at"],
        status=row["status"],
    )


@app.get("/triage", response_model=list[TriageRecord])
def list_triage():
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM triage_items").fetchall()
        return [_row_to_record(row) for row in rows]


@app.post("/triage", response_model=TriageRecord, status_code=201)
def create_triage(req: TriageRequest):
    priority, routing, next_step = evaluate_triage(req)
    title = req.title.strip()
    category = req.category.strip() or "general"
    urgency = req.urgency.lower().strip() or "medium"
    created_at = datetime.now(timezone.utc).isoformat()

    with get_db() as conn:
        cursor = conn.execute(
            """
            INSERT INTO triage_items (
                title, category, urgency, priority, routing, next_step, created_at, status
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
            """,
            (title, category, urgency, priority, routing, next_step, created_at),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT id, title, category, urgency, priority, routing, next_step, created_at, status
            FROM triage_items
            WHERE id = ?
            """,
            (cursor.lastrowid,),
        ).fetchone()

    return _row_to_record(row)


@app.patch("/triage/{item_id}/resolve", response_model=TriageRecord)
def resolve_triage(item_id: int):
    with get_db() as conn:
        conn.execute(
            "UPDATE triage_items SET status = 'resolved' WHERE id = ?",
            (item_id,),
        )
        conn.commit()
        row = conn.execute(
            """
            SELECT id, title, category, urgency, priority, routing, next_step, created_at, status
            FROM triage_items
            WHERE id = ?
            """,
            (item_id,),
        ).fetchone()

    if row is None:
        raise HTTPException(status_code=404, detail="Triage item not found")
    return _row_to_record(row)


@app.delete("/triage/{item_id}", status_code=204)
def delete_triage(item_id: int):
    with get_db() as conn:
        cursor = conn.execute(
            "DELETE FROM triage_items WHERE id = ?",
            (item_id,),
        )
        conn.commit()

    if cursor.rowcount == 0:
        raise HTTPException(status_code=404, detail="Triage item not found")