# YIP 9.0 Triage & Patient Flow PWA

Progressive Web App for triage queue management and patient flow, built with a dual-server architecture (`backend` and `frontend`) and SQLite persistence.

## Architecture
- **Frontend**: Next.js PWA with manifest, icons, and dynamic API base URL configuration
- **Backend**: API server with SQLite persistence (`triage.db`)
- **Repository**: `https://github.com/sanal-shamal/yip-triage-pwa.git`

## Local Setup

### 1. Backend
```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python main.py
