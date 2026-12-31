from datetime import datetime, timezone
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(title="YIP 9.0 Triage API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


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

TRIAGE_QUEUE: list[TriageRecord] = []
NEXT_ID = 1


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


@app.get("/triage", response_model=list[TriageRecord])
def list_triage():
    return TRIAGE_QUEUE


@app.post("/triage", response_model=TriageRecord, status_code=201)
def create_triage(req: TriageRequest):
    global NEXT_ID
    priority, routing, next_step = evaluate_triage(req)
    record = TriageRecord(
        id=NEXT_ID,
        title=req.title.strip(),
        category=req.category.strip() or "general",
        urgency=req.urgency.lower().strip() or "medium",
        priority=priority,
        routing=routing,
        next_step=next_step,
        created_at=datetime.now(timezone.utc).isoformat(),
    )
    TRIAGE_QUEUE.insert(0, record)
    NEXT_ID += 1
    return record

@app.patch("/triage/{item_id}/resolve", response_model=TriageRecord)
def resolve_triage(item_id: int):
    for item in TRIAGE_QUEUE:
        if item.id == item_id:
            item.status = "resolved"
            return item
    raise HTTPException(status_code=404, detail="Triage item not found")