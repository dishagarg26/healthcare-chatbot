"""Dual-mode RAG engine (Local Hybrid BM25/TF-IDF + optional Gemini/Pinecone).

Extracted and upgraded from `swasthya-setu/backend/ai/rag.py`:
- Fixes missing indexing triggers by auto-indexing patient profiles, diagnostic tests,
  and consultation transcripts.
- Adds sentence-aware chunking with overlap.
- Enforces strict `patient_id` metadata filtering in both local and cloud modes so
  records never leak across patients.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timezone
import json
import math
import re
import sqlite3
from typing import Any

from app.config import settings
from app.db import get_conn

TOKEN_RE = re.compile(r"[a-z0-9]+")

MEDICAL_SYNONYMS: dict[str, list[str]] = {
    "allergy": ["allergies", "allergic", "penicillin", "reaction"],
    "allergies": ["allergy", "allergic", "penicillin"],
    "cough": ["respiratory", "sputum", "tb", "tuberculosis", "pneumonia"],
    "breath": ["breathing", "asthma", "wheezing", "spo2", "oxygen"],
    "pain": ["tenderness", "ache", "swelling", "fracture"],
    "medicine": ["medication", "medications", "amlodipine", "metformin", "inhaler"],
    "medications": ["medicine", "medication", "drug", "drugs"],
    "xray": ["radiograph", "scan", "imaging", "mammogram"],
    "doctor": ["review", "notes", "consultation", "transcript"],
    "transcript": ["meeting", "consultation", "conversation"],
    "prescription": ["prescribed", "rx", "medicine", "medicines", "dosage", "precaution", "precautions", "followup"],
    "prescribed": ["prescription", "rx", "medicine", "medicines", "tablet", "capsule"],
    "dosage": ["dose", "tablet", "daily", "morning", "night", "meals", "frequency"],
    "precaution": ["precautions", "avoid", "diet", "lifestyle", "warning", "allergy"],
    "precautions": ["precaution", "avoid", "diet", "lifestyle", "warning"],
    "diet": ["food", "avoid", "drink", "precautions", "lifestyle"],
}


def tokenize(text: str) -> list[str]:
    base_tokens = TOKEN_RE.findall(text.lower())
    expanded = list(base_tokens)
    for tok in base_tokens:
        expanded.extend(MEDICAL_SYNONYMS.get(tok, []))
    return expanded


def chunk_text(text: str, max_chars: int = 420, overlap: int = 80) -> list[str]:
    """Split medical documents into overlapping chunks preserving sentence boundaries."""
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return []
    if len(cleaned) <= max_chars:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    while start < len(cleaned):
        end = min(len(cleaned), start + max_chars)
        if end < len(cleaned):
            split_at = max(cleaned.rfind(". ", start, end), cleaned.rfind("\n", start, end))
            if split_at > start + max_chars // 2:
                end = split_at + 1
        chunk = cleaned[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= len(cleaned):
            break
        next_start = max(start + 1, end - overlap)
        space_idx = cleaned.find(" ", next_start)
        if space_idx != -1 and space_idx < end:
            next_start = space_idx + 1
        start = next_start
    return chunks


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _upsert_local_chunks(
    conn: sqlite3.Connection,
    patient_id: str,
    source_type: str,
    source_id: str,
    title: str,
    full_text: str,
    extra_metadata: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    conn.execute(
        "DELETE FROM rag_chunks WHERE patient_id = ? AND source_type = ? AND source_id = ?",
        (patient_id, source_type, source_id),
    )
    chunks = chunk_text(full_text)
    created = _now_iso()
    records: list[dict[str, Any]] = []
    for idx, chunk in enumerate(chunks):
        chunk_id = f"{source_type}:{source_id}:c{idx}"
        meta = {
            "patient_id": patient_id,
            "source_type": source_type,
            "source_id": source_id,
            "title": title,
            "chunk_index": idx,
            **(extra_metadata or {}),
        }
        conn.execute(
            """
            INSERT INTO rag_chunks (
                id, patient_id, source_type, source_id, title, content, metadata_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (chunk_id, patient_id, source_type, source_id, title, chunk, json.dumps(meta), created),
        )
        records.append({"id": chunk_id, "content": chunk, "metadata": meta})
    return records


def _upsert_pinecone_chunks(records: list[dict[str, Any]]) -> bool:
    if not settings.cloud_vector_enabled or not records:
        return False
    try:
        from google import genai
        from pinecone import Pinecone, ServerlessSpec

        ai_client = genai.Client(api_key=settings.gemini_api_key)
        pc = Pinecone(api_key=settings.pinecone_api_key)
        if settings.pinecone_index_name not in pc.list_indexes().names():
            pc.create_index(
                name=settings.pinecone_index_name,
                dimension=3072,
                metric="cosine",
                spec=ServerlessSpec(cloud="aws", region="us-east-1"),
            )
        index = pc.Index(settings.pinecone_index_name)

        vectors = []
        for rec in records:
            emb = ai_client.models.embed_content(
                model=settings.gemini_embedding_model,
                contents=rec["content"],
            ).embeddings[0].values
            vectors.append(
                {
                    "id": rec["id"],
                    "values": emb,
                    "metadata": {**rec["metadata"], "content": rec["content"]},
                }
            )
        index.upsert(vectors=vectors)
        return True
    except Exception as exc:
        print(f"[RAG] Cloud Pinecone upsert skipped/fallback: {exc}")
        return False


def index_patient_records(patient_id: str, db_path: str | None = None) -> int:
    """Index a patient's profile, diagnostic tests, and transcripts into the RAG store."""
    all_records: list[dict[str, Any]] = []
    with get_conn(db_path) as conn:
        patient = conn.execute("SELECT * FROM patients WHERE id = ?", (patient_id,)).fetchone()
        if not patient:
            return 0

        profile_text = (
            f"Patient Profile for {patient['full_name']}. "
            f"DOB: {patient['date_of_birth']}. Blood Group: {patient['blood_group']}. "
            f"Known Allergies: {patient['known_allergies']}. "
            f"Chronic Conditions: {patient['chronic_conditions']}. "
            f"Current Medications: {patient['current_medications']}. "
            f"Past Surgeries: {patient['past_surgeries']}."
        )
        all_records.extend(
            _upsert_local_chunks(
                conn,
                patient_id=patient_id,
                source_type="patient_profile",
                source_id=patient_id,
                title=f"Health Profile - {patient['full_name']}",
                full_text=profile_text,
            )
        )

        tests = conn.execute(
            "SELECT * FROM diagnostic_tests WHERE patient_id = ?", (patient_id,)
        ).fetchall()
        for t in tests:
            symptoms = ", ".join(json.loads(t["symptoms"] or "[]"))
            vitals = json.dumps(json.loads(t["vitals"] or "{}"))
            test_text = (
                f"Diagnostic Test ({t['test_type']}) on {t['created_at']}. "
                f"Status: {t['status']}. "
                f"AI Model: {t['ai_model_name']}, Prediction: {t['prediction_label']}, "
                f"Risk Level: {t['risk_level']} (Score: {t['risk_score']}, Confidence: {t['confidence']}). "
                f"Reported Symptoms: {symptoms or 'None'}. Vitals: {vitals}. "
                f"Doctor Decision: {t['doctor_decision'] or 'Pending'}. "
                f"Doctor Clinical Notes: {t['doctor_notes'] or 'Awaiting doctor review'}."
            )
            all_records.extend(
                _upsert_local_chunks(
                    conn,
                    patient_id=patient_id,
                    source_type="diagnostic_test",
                    source_id=t["id"],
                    title=f"{t['test_type']} Screening ({t['status']})",
                    full_text=test_text,
                    extra_metadata={"test_type": t["test_type"], "risk_level": t["risk_level"]},
                )
            )

        transcripts = conn.execute(
            "SELECT * FROM meeting_transcripts WHERE patient_id = ?", (patient_id,)
        ).fetchall()
        for tr in transcripts:
            tr_text = (
                f"Consultation Transcript on {tr['consultation_date']}:\n"
                f"{tr['transcript_text']}"
            )
            all_records.extend(
                _upsert_local_chunks(
                    conn,
                    patient_id=patient_id,
                    source_type="meeting_transcript",
                    source_id=tr["id"],
                    title=f"Consultation Transcript ({tr['consultation_date']})",
                    full_text=tr_text,
                    extra_metadata={"consultation_date": tr["consultation_date"]},
                )
            )

        prescriptions = conn.execute(
            "SELECT * FROM prescriptions WHERE patient_id = ?", (patient_id,)
        ).fetchall()
        for rx in prescriptions:
            meds = "; ".join(
                f"{m.get('name', '')} ({m.get('dosage', '')} {m.get('frequency', '')} {m.get('duration', '')} {m.get('notes', '')})".strip()
                for m in json.loads(rx["medicines_json"] or "[]")
            )
            precautions = "; ".join(json.loads(rx["precautions_json"] or "[]"))
            rx_text = (
                f"Prescription from {rx['doctor_name'] or 'Doctor'} on {rx['visit_date']} (File: {rx['file_name'] or 'uploaded'}).\n"
                f"Prescribed Medicines & Dosage: {meds or 'See raw text'}.\n"
                f"Precautions & Dietary/Lifestyle Advice: {precautions or 'None listed'}.\n"
                f"Follow-up Instructions: {rx['follow_up_instructions'] or 'None listed'}.\n"
                f"Raw Prescription Text: {rx['raw_text']}"
            )
            all_records.extend(
                _upsert_local_chunks(
                    conn,
                    patient_id=patient_id,
                    source_type="prescription",
                    source_id=rx["id"],
                    title=f"Prescription - {rx['doctor_name'] or 'Doctor'} ({rx['visit_date']})",
                    full_text=rx_text,
                    extra_metadata={"visit_date": rx["visit_date"], "doctor_name": rx["doctor_name"]},
                )
            )

    _upsert_pinecone_chunks(all_records)
    return len(all_records)


def index_all_patients(db_path: str | None = None) -> int:
    with get_conn(db_path) as conn:
        rows = conn.execute("SELECT id FROM patients").fetchall()
    total = 0
    for row in rows:
        total += index_patient_records(row["id"], db_path=db_path)
    return total


def index_custom_document(
    patient_id: str,
    source_type: str,
    source_id: str,
    title: str,
    content: str,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        records = _upsert_local_chunks(
            conn,
            patient_id=patient_id,
            source_type=source_type,
            source_id=source_id,
            title=title,
            full_text=content,
        )
    _upsert_pinecone_chunks(records)
    return records


def _local_hybrid_search(
    query: str,
    patient_id: str,
    top_k: int = 4,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    with get_conn(db_path) as conn:
        rows = conn.execute(
            "SELECT * FROM rag_chunks WHERE patient_id = ?",
            (patient_id,),
        ).fetchall()

    if not rows:
        return []

    query_tokens = tokenize(query)
    if not query_tokens:
        return []

    docs_tokens = [tokenize(f"{r['title']} {r['content']}") for r in rows]
    num_docs = len(docs_tokens)
    avg_dl = sum(len(dt) for dt in docs_tokens) / max(num_docs, 1)

    df: Counter[str] = Counter()
    for dt in docs_tokens:
        df.update(set(dt))

    k1 = 1.5
    b = 0.75
    query_tf = Counter(query_tokens)
    q_lower = query.lower()

    scored: list[dict[str, Any]] = []
    for row, dt in zip(rows, docs_tokens):
        tf = Counter(dt)
        dl = len(dt) or 1
        bm25 = 0.0
        for term, q_count in query_tf.items():
            if term not in tf:
                continue
            idf = math.log((num_docs - df[term] + 0.5) / (df[term] + 0.5) + 1.0)
            freq = tf[term]
            denom = freq + k1 * (1.0 - b + b * (dl / avg_dl))
            bm25 += idf * ((freq * (k1 + 1.0)) / denom) * min(q_count, 2)

        # Normalize smoothly into (0, 1) while preserving raw ranking precision
        overlap = len(set(query_tf.keys()) & set(tf.keys())) / max(len(set(query_tf.keys())), 1)
        phrase_boost = 0.25 if q_lower in row["content"].lower() else 0.0
        raw_score = bm25 * 0.45 + overlap * 0.8 + phrase_boost
        score = round(raw_score / (1.0 + 0.55 * raw_score), 4)

        if score > 0.05:
            scored.append(
                {
                    "id": row["id"],
                    "title": row["title"],
                    "source_type": row["source_type"],
                    "source_id": row["source_id"],
                    "content": row["content"],
                    "score": score,
                    "_raw": raw_score,
                    "backend": "local_hybrid_bm25",
                }
            )

    scored.sort(key=lambda item: item["_raw"], reverse=True)
    return [{k: v for k, v in item.items() if k != "_raw"} for item in scored[:top_k]]


def search_rag(
    query: str,
    patient_id: str,
    top_k: int = 4,
    db_path: str | None = None,
) -> list[dict[str, Any]]:
    """Query patient-scoped RAG records using Pinecone+Gemini if configured, else local hybrid."""
    if settings.cloud_vector_enabled:
        try:
            from google import genai
            from pinecone import Pinecone

            ai_client = genai.Client(api_key=settings.gemini_api_key)
            q_emb = ai_client.models.embed_content(
                model=settings.gemini_embedding_model,
                contents=query,
            ).embeddings[0].values
            pc = Pinecone(api_key=settings.pinecone_api_key)
            index = pc.Index(settings.pinecone_index_name)
            resp = index.query(
                vector=q_emb,
                top_k=top_k,
                include_metadata=True,
                filter={"patient_id": str(patient_id)},
            )
            cloud_hits = []
            for m in resp.get("matches", []):
                meta = m.get("metadata", {})
                cloud_hits.append(
                    {
                        "id": m["id"],
                        "title": meta.get("title", "Medical Record"),
                        "source_type": meta.get("source_type", "unknown"),
                        "source_id": meta.get("source_id", ""),
                        "content": meta.get("content", ""),
                        "score": round(float(m.get("score", 0.0)), 4),
                        "backend": "pinecone_gemini",
                    }
                )
            if cloud_hits:
                return cloud_hits
        except Exception as exc:
            print(f"[RAG] Cloud query failed, falling back to local hybrid: {exc}")

    return _local_hybrid_search(query=query, patient_id=patient_id, top_k=top_k, db_path=db_path)
