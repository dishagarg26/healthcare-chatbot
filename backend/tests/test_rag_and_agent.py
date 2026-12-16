"""End-to-end tests for Dual-Mode RAG, patient isolation, tools, and FastAPI routes."""

from __future__ import annotations

import os
from pathlib import Path
import tempfile

from fastapi.testclient import TestClient
import pytest


@pytest.fixture()
def temp_client(monkeypatch):
    with tempfile.TemporaryDirectory() as tmpdir:
        db_file = str(Path(tmpdir) / "test_rag.db")
        monkeypatch.setenv("DATABASE_PATH", db_file)

        # Ensure zero-config local mode during tests
        from app import config
        monkeypatch.setattr(config.settings, "gemini_api_key", "", raising=False)
        monkeypatch.setattr(config.settings, "pinecone_api_key", "", raising=False)

        from app.db import init_db
        from app.rag import index_all_patients
        from app.main import app

        init_db(db_file)
        index_all_patients(db_file)

        with TestClient(app) as client:
            yield client


def test_health_and_patients_seeded(temp_client: TestClient):
    res = temp_client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["patients"] >= 3
    assert body["indexed_chunks"] > 0

    pts = temp_client.get("/api/patients").json()
    assert len(pts) >= 3


def test_rag_patient_isolation(temp_client: TestClient):
    """Patient A's Penicillin allergy and TB transcript must not leak into Patient C's RAG search."""
    res_aarav = temp_client.post(
        "/api/rag/search",
        json={"patient_id": "pat-aarav-001", "query": "Penicillin allergy sputum CBNAAT", "top_k": 3},
    )
    assert res_aarav.status_code == 200
    hits_aarav = res_aarav.json()["results"]
    assert any("Penicillin" in h["content"] or "CBNAAT" in h["content"] for h in hits_aarav)

    res_rohan = temp_client.post(
        "/api/rag/search",
        json={"patient_id": "pat-rohan-003", "query": "Penicillin allergy sputum CBNAAT", "top_k": 3},
    )
    assert res_rohan.status_code == 200
    hits_rohan = res_rohan.json()["results"]
    assert not any("CBNAAT" in h["content"] for h in hits_rohan)


def test_ingest_transcript_auto_indexes_and_answers(temp_client: TestClient):
    add_res = temp_client.post(
        "/api/patients/pat-rohan-003/transcripts",
        json={
            "consultation_date": "2026-12-17",
            "transcript_text": "Patient reports persistent wrist stiffness after immobilization; advised physiotherapy.",
        },
    )
    assert add_res.status_code == 200
    assert add_res.json()["indexed_chunks"] > 0

    chat_res = temp_client.post(
        "/api/chatbot/query",
        json={
            "patient_id": "pat-rohan-003",
            "message": "What did my recent consultation transcript say about wrist stiffness?",
        },
    )
    assert chat_res.status_code == 200
    data = chat_res.json()
    assert "physiotherapy" in data["reply"].lower() or "stiffness" in data["reply"].lower()
    assert len(data["tool_calls"]) >= 1
    assert len(data["retrieved_sources"]) >= 1


def test_nearby_doctors_and_appointment_booking(temp_client: TestClient):
    doc_res = temp_client.post(
        "/api/chatbot/query",
        json={
            "patient_id": "pat-aarav-001",
            "message": "Find nearby TB specialists",
            "latitude": 28.5672,
            "longitude": 77.2100,
        },
    )
    assert doc_res.status_code == 200
    assert "Ananya Mehta" in doc_res.json()["reply"]

    book_res = temp_client.post(
        "/api/chatbot/query",
        json={
            "patient_id": "pat-priya-002",
            "message": "Book a diagnostic appointment at a nearby center",
            "latitude": 19.0022,
            "longitude": 72.8416,
        },
    )
    assert book_res.status_code == 200
    assert "Booked an in-person diagnostic appointment" in book_res.json()["reply"]


def test_prescription_upload_and_doctor_visit_summary(temp_client: TestClient):
    import base64

    rx_text = (
        "Rx - Dr. Rajeshwar Singh\n"
        "Date: 2026-12-16\n"
        "Medicines:\n"
        "1. Tab Aceclofenac 100mg - 1 tablet twice daily after meals for 7 days\n"
        "Precautions & Diet:\n"
        "- Immobilize right wrist with splint; avoid lifting heavy objects.\n"
        "Follow-up: Return after 15 days for repeat wrist X-ray.\n"
    )
    up_res = temp_client.post(
        "/api/patients/pat-rohan-003/prescriptions",
        json={
            "file_name": "wrist_rx.txt",
            "mime_type": "text/plain",
            "file_base64": base64.b64encode(rx_text.encode("utf-8")).decode("utf-8"),
        },
    )
    assert up_res.status_code == 200
    assert len(up_res.json()["medicines"]) == 1

    ask_res = temp_client.post(
        "/api/chatbot/query",
        json={
            "patient_id": "pat-rohan-003",
            "message": "What medicines and precautions were prescribed in my uploaded prescription?",
        },
    )
    assert ask_res.status_code == 200
    assert "Aceclofenac" in ask_res.json()["reply"]

    sum_res = temp_client.get("/api/doctor/patient-summary?q=pat-aarav-001")
    assert sum_res.status_code == 200
    summary = sum_res.json()
    assert summary["patient"]["id"] == "pat-aarav-001"
    assert len(summary["prescribed_medicines"]) >= 1
    assert len(summary["follow_up_instructions"]) >= 1
