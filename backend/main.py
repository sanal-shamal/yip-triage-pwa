from fastapi import FastAPI

app = FastAPI(title="YIP 9.0 Triage & Patient Flow API")

@app.get("/health")
def health_check():
    return {"status": "ok"}
