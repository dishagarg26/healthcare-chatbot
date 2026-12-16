# Swasthya Health RAG Chatbot (Standalone Edition)

An independent, interview-ready **Medical RAG & Tool-Calling Chatbot** extracted from [Swasthya Setu](https://github.com/AdvityaDua/swasthya-setu).

It preserves the multi-tool medical assistant, patient-scoped RAG retrieval, Haversine doctor/diagnostic-center lookup, and Sarvam AI voice support while removing heavy Django/PostgreSQL/PyTorch/Cloudflare R2 dependencies so the chatbot runs cleanly out of the box.

---

## Key Capabilities & Improvements Over the Original Repo

- **Dual-Mode Architecture (Zero-Config Local + Optional Cloud)**:
  - **Local Mode (default, zero API keys needed)**: SQLite EHR store + overlapping sentence chunking + Hybrid BM25/TF-IDF retrieval + deterministic tool-calling agent.
  - **Cloud Mode (when `.env` keys are provided)**: Google **Gemini 2.5 Flash** tool calling + **Gemini Embeddings** + **Pinecone** vector search + **Sarvam AI** Indic STT/TTS.
- **Prescription Upload & RAG Patient Assistant**: Upload handwritten prescription images (via Gemini Vision OCR when `GEMINI_API_KEY` is configured, or sample/reviewable text locally) or documents, automatically extract medicines, dosages, precautions, and follow-up instructions, index them into the RAG store, and answer mid-treatment patient questions strictly from those records.
- **Doctor Patient ID Lookup & Automated Visit Summary**: Dedicated Doctor Dashboard where entering a Patient ID, phone, or ABHA ID generates an instant handover brief highlighting allergies, previous visit symptoms/issues, prescribed medicines, precautions, recent diagnostic screenings, and follow-up instructions.
- **Strict Patient Isolation**: Every RAG query and tool execution is scoped to the active `patient_id` (enforced server-side and via vector metadata filters), preventing cross-patient data leakage.
- **Auto-Indexing on Record Ingestion**: Fixes a gap in the original repository by automatically re-indexing patient profiles, diagnostic test results, and consultation transcripts into the RAG index whenever records are created or updated.
- **Live "RAG & Tool Inspector" UI**: A 3-pane React + Tailwind workbench showing real-time tool invocations, JSON arguments/outputs, retrieved RAG chunks with relevance scores, and patient EHR records—ideal for walking interviewers through the internals.

---

## Project Structure

```text
swasthya-health-rag/
├── backend-node/          # Zero-dependency Node.js 24 backend (node:http + node:sqlite + node:test)
│   ├── src/
│   │   ├── server.js      # HTTP server & API routes
│   │   ├── agent.js       # 9 medical tools + Gemini/Local dual-mode router
│   │   ├── rag.js         # Chunking, local hybrid BM25, optional Pinecone+Gemini
│   │   └── db.js          # Built-in node:sqlite schema & demo dataset
│   └── tests/
│       └── rag_and_agent.test.js
├── backend/               # Python 3.11+ FastAPI equivalent backend
│   ├── app/
│   │   ├── main.py        # FastAPI routes (/health, /patients, /directory, /rag, /chatbot)
│   │   ├── agent.py       # 9 medical tools + Gemini/Local dual-mode router
│   │   ├── rag.py         # Chunking, local hybrid BM25, optional Pinecone+Gemini
│   │   ├── db.py          # SQLite schema & Indian healthcare demo dataset
│   │   ├── sarvam.py      # Optional Sarvam AI Indic STT/TTS wrapper
│   │   └── config.py      # Environment configuration
│   ├── tests/
│   │   └── test_rag_and_agent.py
│   ├── requirements.txt
│   ├── pyproject.toml
│   └── .env.example
└── frontend/
    ├── src/
    │   ├── App.jsx
    │   ├── api.js
    │   └── components/
    │       ├── InspectorPanel.jsx
    │       └── AddRecordModal.jsx
    ├── package.json
    └── vite.config.js
```

---

## Quickstart

### Option A: Zero-Dependency Node.js 24 Backend (Runs Immediately, No `pip` Needed)

```powershell
cd backend-node
npm test     # Runs built-in node:test suite
npm start    # Starts API on http://127.0.0.1:8000
```

### Option B: Python 3.11+ & FastAPI Backend

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# Optional: copy .env.example to .env and add GEMINI_API_KEY / PINECONE_API_KEY
uvicorn app.main:app --reload --port 8000
```

Run backend tests:

```powershell
pytest
```

### 2. Frontend (React 19 + Vite + TailwindCSS v4)

```powershell
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` in your browser. Vite proxies `/api/*` directly to `http://127.0.0.1:8000`.

---

## API Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| `GET` | `/api/health` | Runtime mode (`local` vs `gemini`/`pinecone`) & chunk counts |
| `GET` | `/api/patients` | List seeded demo patients |
| `GET` | `/api/patients/{patient_id}/records` | Full EHR view + indexed RAG chunks |
| `POST` | `/api/patients/{patient_id}/transcripts` | Add consultation transcript & auto-index into RAG |
| `POST` | `/api/patients/{patient_id}/tests` | Add diagnostic test & auto-index into RAG |
| `POST` | `/api/rag/search` | Direct patient-scoped RAG chunk retrieval probe |
| `POST` | `/api/chatbot/query` | Ask the medical assistant (returns reply + tool trace + RAG sources) |
| `POST` | `/api/chatbot/voice` | Voice/text query with optional Sarvam AI STT/TTS |
