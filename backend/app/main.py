"""FastAPI application for the standalone Swasthya Health RAG Chatbot."""

from __future__ import annotations

import base64
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import json
import os
import tempfile
from typing import Any
import uuid

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.agent import LANGUAGE_NAMES, ask_chatbot, get_haversine_distance
from app.config import settings
from app.db import get_conn, init_db
from app.prescriptions import generate_doctor_visit_summary, save_and_index_prescription
from app.rag import index_all_patients, index_patient_records, search_rag
from app.sarvam import SarvamService


@asynccontextmanager
async def lifespan(_: FastAPI):
    init_db()
    index_all_patients()
    yield


app = FastAPI(
    title="Swasthya Health RAG Chatbot",
    description="Standalone Dual-Mode Medical RAG & Tool-Calling Assistant extracted from Swasthya Setu",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(settings.cors_origins) or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class ChatQueryRequest(BaseModel):
    patient_id: str = Field(..., description="Patient ID scoping all RAG and tool queries")
    message: str = Field(..., min_length=1, description="User natural-language question")
    language: str = Field(default="en", description="ISO language code (en, hi, ta, ...)")
    latitude: float | None = None
    longitude: float | None = None
    voice_mode: bool = False


class AddTranscriptRequest(BaseModel):
    consultation_date: str = Field(default="2026-12-17")
    transcript_text: str = Field(..., min_length=5)


class AddDiagnosticTestRequest(BaseModel):
    test_type: str = Field(..., description="TB | PNEUMONIA | BREAST_CANCER | FRACTURE")
    prediction_label: str = Field(...)
    risk_level: str = Field(..., description="LOW | MODERATE | HIGH")
    confidence: float = Field(default=0.85, ge=0.0, le=1.0)
    symptoms: list[str] = Field(default_factory=list)
    doctor_notes: str | None = None


class AddPrescriptionRequest(BaseModel):
    file_name: str = Field(default="prescription.txt")
    mime_type: str = Field(default="text/plain")
    file_base64: str = Field(default="")
    raw_text: str = Field(default="")
    doctor_name: str = Field(default="")
    visit_date: str = Field(default="")


class RagSearchRequest(BaseModel):
    patient_id: str
    query: str = Field(..., min_length=1)
    top_k: int = Field(default=4, ge=1, le=10)


class VoiceQueryRequest(BaseModel):
    patient_id: str
    audio_base64: str | None = None
    text: str | None = None
    mime_type: str = "audio/wav"
    language: str = "en"


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    with get_conn() as conn:
        patient_count = conn.execute("SELECT COUNT(*) FROM patients").fetchone()[0]
        chunk_count = conn.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0]

    return {
        "status": "ok",
        "llm_mode": "gemini_cloud" if settings.cloud_llm_enabled else "local_hybrid_agent",
        "vector_mode": "pinecone_gemini" if settings.cloud_vector_enabled else "local_hybrid_bm25",
        "voice_enabled": settings.voice_enabled,
        "patients": patient_count,
        "indexed_chunks": chunk_count,
        "supported_languages": LANGUAGE_NAMES,
    }


@app.get("/api/patients")
def list_patients() -> list[dict[str, Any]]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM patients ORDER BY full_name").fetchall()
    return [
        {
            "id": r["id"],
            "full_name": r["full_name"],
            "phone": r["phone"],
            "abha_id": r["abha_id"],
            "preferred_language": r["preferred_language"],
            "blood_group": r["blood_group"],
            "known_allergies": r["known_allergies"],
            "chronic_conditions": r["chronic_conditions"],
        }
        for r in rows
    ]


@app.get("/api/directory")
def get_directory(lat: float = 28.5672, lon: float = 77.21) -> dict[str, Any]:
    with get_conn() as conn:
        docs = conn.execute("SELECT * FROM doctors").fetchall()
        pracs = conn.execute("SELECT * FROM practitioners").fetchall()
    doctors = [
        {
            **dict(d),
            "is_teleconsult_available": bool(d["is_teleconsult_available"]),
            "distance_km": get_haversine_distance(lat, lon, float(d["latitude"]), float(d["longitude"]))
            if d["latitude"] is not None and d["longitude"] is not None
            else None,
        }
        for d in docs
    ]
    practitioners = [
        {
            **dict(p),
            "services_offered": json.loads(p["services_offered"] or "[]"),
            "distance_km": get_haversine_distance(lat, lon, float(p["latitude"]), float(p["longitude"]))
            if p["latitude"] is not None and p["longitude"] is not None
            else None,
        }
        for p in pracs
    ]
    doctors.sort(key=lambda d: d["distance_km"] if d["distance_km"] is not None else float("inf"))
    practitioners.sort(key=lambda p: p["distance_km"] if p["distance_km"] is not None else float("inf"))
    return {"doctors": doctors, "practitioners": practitioners}


@app.get("/api/patients/{patient_id}/records")
def get_patient_records(patient_id: str) -> dict[str, Any]:
    with get_conn() as conn:
        patient = conn.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")

        tests = conn.execute(
            "SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC",
            (patient_id,),
        ).fetchall()
        transcripts = conn.execute(
            "SELECT * FROM meeting_transcripts WHERE patient_id = ? ORDER BY created_at DESC",
            (patient_id,),
        ).fetchall()
        referrals = conn.execute(
            """
            SELECT r.*, d.full_name AS doctor_name
            FROM referrals r LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
            WHERE r.patient_id = ? ORDER BY r.created_at DESC
            """,
            (patient_id,),
        ).fetchall()
        appointments = conn.execute(
            """
            SELECT a.*, p.diagnostic_center_name
            FROM appointments a LEFT JOIN practitioners p ON a.practitioner_id = p.id
            WHERE a.patient_id = ? ORDER BY a.scheduled_time DESC
            """,
            (patient_id,),
        ).fetchall()
        consultations = conn.execute(
            """
            SELECT c.*, d.full_name AS doctor_name
            FROM consultations c LEFT JOIN doctors d ON c.doctor_id = d.id
            WHERE c.patient_id = ? ORDER BY c.created_at DESC
            """,
            (patient_id,),
        ).fetchall()
        prescriptions = conn.execute(
            "SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC",
            (patient_id,),
        ).fetchall()
        chunks = conn.execute(
            "SELECT id, source_type, title, content FROM rag_chunks WHERE patient_id = ?",
            (patient_id,),
        ).fetchall()

    return {
        "patient": {
            "id": patient["id"],
            "full_name": patient["full_name"],
            "phone": patient["phone"],
            "abha_id": patient["abha_id"],
            "date_of_birth": patient["date_of_birth"],
            "blood_group": patient["blood_group"],
            "known_allergies": patient["known_allergies"],
            "chronic_conditions": patient["chronic_conditions"],
            "current_medications": json.loads(patient["current_medications"] or "[]"),
            "past_surgeries": json.loads(patient["past_surgeries"] or "[]"),
        },
        "diagnostic_tests": [
            {
                "id": t["id"],
                "test_type": t["test_type"],
                "status": t["status"],
                "prediction_label": t["prediction_label"],
                "risk_level": t["risk_level"],
                "confidence": t["confidence"],
                "symptoms": json.loads(t["symptoms"] or "[]"),
                "vitals": json.loads(t["vitals"] or "{}"),
                "doctor_decision": t["doctor_decision"],
                "doctor_notes": t["doctor_notes"],
                "created_at": t["created_at"],
            }
            for t in tests
        ],
        "transcripts": [dict(tr) for tr in transcripts],
        "prescriptions": [
            {
                "id": rx["id"],
                "doctor_name": rx["doctor_name"],
                "visit_date": rx["visit_date"],
                "file_name": rx["file_name"],
                "mime_type": rx["mime_type"],
                "image_data_url": rx["image_data_url"],
                "raw_text": rx["raw_text"],
                "medicines": json.loads(rx["medicines_json"] or "[]"),
                "precautions": json.loads(rx["precautions_json"] or "[]"),
                "follow_up_instructions": rx["follow_up_instructions"],
                "extraction_method": rx["extraction_method"],
                "created_at": rx["created_at"],
            }
            for rx in prescriptions
        ],
        "referrals": [dict(r) for r in referrals],
        "appointments": [dict(a) for a in appointments],
        "consultations": [dict(c) for c in consultations],
        "indexed_chunks": [dict(ch) for ch in chunks],
    }


@app.post("/api/patients/{patient_id}/transcripts")
def add_transcript(patient_id: str, payload: AddTranscriptRequest) -> dict[str, Any]:
    with get_conn() as conn:
        patient = conn.execute("SELECT id FROM patients WHERE id = ?", (patient_id,)).fetchone()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        tr_id = f"tr-{uuid.uuid4().hex[:8]}"
        now_iso = datetime.now(timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO meeting_transcripts (
                id, patient_id, doctor_id, consultation_date, transcript_text, created_at
            ) VALUES (?, ?, NULL, ?, ?, ?)
            """,
            (tr_id, patient_id, payload.consultation_date, payload.transcript_text, now_iso),
        )
    chunk_count = index_patient_records(patient_id)
    return {"id": tr_id, "indexed_chunks": chunk_count, "message": "Transcript added and indexed into RAG."}


@app.post("/api/patients/{patient_id}/tests")
def add_diagnostic_test(patient_id: str, payload: AddDiagnosticTestRequest) -> dict[str, Any]:
    with get_conn() as conn:
        patient = conn.execute("SELECT id FROM patients WHERE id = ?", (patient_id,)).fetchone()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        test_id = f"test-{uuid.uuid4().hex[:8]}"
        now_iso = datetime.now(timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO diagnostic_tests (
                id, patient_id, practitioner_id, test_type, status,
                ai_model_name, prediction_label, risk_level, risk_score, confidence,
                symptoms, vitals, doctor_decision, doctor_notes, created_at
            ) VALUES (?, ?, 'prac-delhi-001', ?, 'AI_DONE', ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)
            """,
            (
                test_id,
                patient_id,
                payload.test_type,
                f"SwasthyaAI-{payload.test_type}",
                payload.prediction_label,
                payload.risk_level,
                payload.confidence,
                payload.confidence,
                json.dumps(payload.symptoms),
                "CONFIRM" if payload.doctor_notes else None,
                payload.doctor_notes,
                now_iso,
            ),
        )
    chunk_count = index_patient_records(patient_id)
    return {"id": test_id, "indexed_chunks": chunk_count, "message": "Diagnostic test added and indexed into RAG."}


@app.post("/api/patients/{patient_id}/prescriptions")
def upload_prescription(patient_id: str, payload: AddPrescriptionRequest) -> dict[str, Any]:
    try:
        return save_and_index_prescription(
            patient_id=patient_id,
            file_name=payload.file_name,
            mime_type=payload.mime_type,
            file_base64=payload.file_base64,
            raw_text=payload.raw_text,
            doctor_name=payload.doctor_name,
            visit_date=payload.visit_date,
        )
    except ValueError as exc:
        code = 404 if "not found" in str(exc).lower() else 400
        raise HTTPException(status_code=code, detail=str(exc)) from exc


@app.get("/api/doctor/patient-summary")
def doctor_patient_summary(q: str) -> dict[str, Any]:
    summary = generate_doctor_visit_summary(q)
    if not summary:
        raise HTTPException(status_code=404, detail=f'No patient found matching "{q}"')
    return summary


@app.post("/api/rag/search")
def rag_search(payload: RagSearchRequest) -> dict[str, Any]:
    results = search_rag(query=payload.query, patient_id=payload.patient_id, top_k=payload.top_k)
    return {"patient_id": payload.patient_id, "query": payload.query, "results": results}


@app.post("/api/rag/reindex/{patient_id}")
def rag_reindex(patient_id: str) -> dict[str, Any]:
    count = index_patient_records(patient_id)
    if count == 0:
        raise HTTPException(status_code=404, detail="Patient not found or nothing to index")
    return {"patient_id": patient_id, "indexed_chunks": count}


@app.post("/api/chatbot/query")
def query_chatbot(payload: ChatQueryRequest) -> dict[str, Any]:
    with get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM patients WHERE id = ?", (payload.patient_id,)).fetchone()
    if not exists:
        raise HTTPException(status_code=404, detail="Patient not found")

    result = ask_chatbot(
        patient_id=payload.patient_id,
        user_message=payload.message,
        latitude=payload.latitude,
        longitude=payload.longitude,
        voice_mode=payload.voice_mode,
        language_code=payload.language,
    )
    return result


@app.post("/api/chatbot/voice")
def voice_query(payload: VoiceQueryRequest) -> dict[str, Any]:
    with get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM patients WHERE id = ?", (payload.patient_id,)).fetchone()
    if not exists:
        raise HTTPException(status_code=404, detail="Patient not found")

    sarvam = SarvamService()
    user_text = (payload.text or "").strip()
    lang_code = payload.language

    if not user_text and payload.audio_base64:
        if not sarvam.is_configured:
            raise HTTPException(
                status_code=400,
                detail="Audio transcription requires SARVAM_API_KEY in backend/.env. Send text instead in local mode.",
            )
        ext = ".ogg" if "ogg" in payload.mime_type else ".wav"
        audio_bytes = base64.b64decode(payload.audio_base64)
        with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
            tmp.write(audio_bytes)
            tmp_path = tmp.name
        try:
            user_text, detected_lang = sarvam.speech_to_text_native(tmp_path)
            if detected_lang:
                lang_code = detected_lang.split("-")[0]
        finally:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)

    if not user_text:
        raise HTTPException(status_code=400, detail="Provide either text or audio_base64.")

    result = ask_chatbot(
        patient_id=payload.patient_id,
        user_message=user_text,
        voice_mode=True,
        language_code=lang_code,
    )
    reply_audio = sarvam.text_to_speech(result["reply"], target_language_code=f"{lang_code}-IN") if sarvam.is_configured else ""
    return {
        **result,
        "transcribed_text": user_text,
        "reply_audio_base64": reply_audio or None,
    }
