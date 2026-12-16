"""Prescription OCR/parser and Doctor Automated Visit Summary helpers."""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import json
import re
from typing import Any
import uuid

from app.config import settings
from app.db import get_conn
from app.rag import index_patient_records

MED_PREFIX_RE = re.compile(
    r"^(?:\d+[.)]\s*|[-*]\s*)?(?:tab\.?|tablet|cap\.?|capsule|syp\.?|syrup|inj\.?|inhaler|drop|drops|oint\.?)\b",
    re.IGNORECASE,
)


def parse_prescription_text_locally(raw_text: str, doctor_name: str = "", visit_date: str = "") -> dict[str, Any]:
    lines = [line.strip() for line in str(raw_text or "").splitlines() if line.strip()]
    resolved_doctor = doctor_name
    resolved_date = visit_date or datetime.now(timezone.utc).date().isoformat()
    medicines: list[dict[str, str]] = []
    precautions: list[str] = []
    follow_up = ""
    section = ""

    for line in lines:
        lower = line.lower()
        if not resolved_doctor and (lower.startswith("rx") or "dr." in lower):
            match = re.search(r"dr\.?\s+[a-z][a-z\s.]{2,40}", line, re.IGNORECASE)
            if match:
                resolved_doctor = match.group(0).strip()
        date_match = re.search(r"\b(20\d{2}-\d{2}-\d{2})\b", line)
        if date_match:
            resolved_date = date_match.group(1)

        if lower.startswith("medicine") or lower.startswith("rx:"):
            section = "meds"
            continue
        if any(k in lower for k in ["precaution", "diet", "advice", "lifestyle"]):
            section = "precautions"
            continue
        if lower.startswith("follow-up") or lower.startswith("follow up") or lower.startswith("review after"):
            follow_up = re.sub(r"^follow[-\s]?up:\s*", "", line, flags=re.IGNORECASE).strip()
            section = "followup"
            continue

        clean_line = re.sub(r"^(\d+[.)]\s*|[-*]\s*)", "", line).strip()
        if section == "meds" or MED_PREFIX_RE.match(line):
            parts = re.split(r"\s+-\s+|\s+—\s+", clean_line)
            medicines.append(
                {
                    "name": parts[0].strip() if parts else clean_line,
                    "dosage": parts[1].strip() if len(parts) > 1 else "As prescribed",
                    "frequency": parts[2].strip() if len(parts) > 2 else "",
                    "duration": "",
                    "notes": " - ".join(parts[3:]).strip() if len(parts) > 3 else "",
                }
            )
        elif section == "precautions" or any(
            k in lower for k in ["avoid", "drink", "diet", "rest", "monitor", "walk"]
        ):
            precautions.append(clean_line)
        elif "follow up" in lower or "follow-up" in lower or ("days" in lower and "return" in lower):
            follow_up = f"{follow_up} {clean_line}".strip()

    return {
        "doctor_name": resolved_doctor or "Attending Physician",
        "visit_date": resolved_date,
        "medicines": medicines,
        "precautions": precautions,
        "follow_up_instructions": follow_up or "Follow up as advised by your physician.",
        "raw_text": str(raw_text or "").strip(),
    }


def save_and_index_prescription(
    patient_id: str,
    file_name: str = "prescription.txt",
    mime_type: str = "text/plain",
    file_base64: str = "",
    raw_text: str = "",
    doctor_name: str = "",
    visit_date: str = "",
    db_path: str | None = None,
) -> dict[str, Any]:
    decoded_text = (raw_text or "").strip()
    if not decoded_text and file_base64 and (
        mime_type.startswith("text/") or "json" in mime_type or file_name.lower().endswith((".txt", ".md", ".csv", ".json"))
    ):
        decoded_text = base64.b64decode(file_base64).decode("utf-8", errors="ignore").strip()

    extracted: dict[str, Any] | None = None
    if settings.gemini_api_key and file_base64:
        try:
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=settings.gemini_api_key)
            prompt = (
                "Extract structured prescription data and return ONLY valid JSON with keys: "
                "doctor_name, visit_date (YYYY-MM-DD), raw_text, medicines (list of {name, dosage, frequency, duration, notes}), "
                "precautions (list of strings), follow_up_instructions."
            )
            parts: list[Any] = [prompt]
            if mime_type.startswith("image/") or mime_type == "application/pdf":
                parts.append(types.Part.from_bytes(data=base64.b64decode(file_base64), mime_type=mime_type))
            elif decoded_text:
                parts.append(f"Document text:\n{decoded_text}")
            resp = client.models.generate_content(
                model=settings.gemini_model,
                contents=parts,
                config=types.GenerateContentConfig(response_mime_type="application/json", temperature=0.1),
            )
            parsed = json.loads(resp.text)
            extracted = {
                "doctor_name": parsed.get("doctor_name") or doctor_name or "Attending Physician",
                "visit_date": parsed.get("visit_date") or visit_date or datetime.now(timezone.utc).date().isoformat(),
                "raw_text": parsed.get("raw_text") or decoded_text or "(Extracted via Gemini Vision)",
                "medicines": parsed.get("medicines") or [],
                "precautions": parsed.get("precautions") or [],
                "follow_up_instructions": parsed.get("follow_up_instructions") or "Follow up as advised.",
                "extraction_method": "gemini_vision_ocr",
            }
        except Exception:
            extracted = None

    if extracted is None:
        if not decoded_text:
            raise ValueError(
                "Image OCR requires GEMINI_API_KEY in backend/.env, or include the prescription text/notes before saving."
            )
        local = parse_prescription_text_locally(decoded_text, doctor_name=doctor_name, visit_date=visit_date)
        extracted = {
            **local,
            "extraction_method": (
                "image_with_local_review_parser" if file_base64 and mime_type.startswith("image/") else "local_text_parser"
            ),
        }

    image_data_url = (
        f"data:{mime_type};base64,{file_base64}"
        if file_base64 and mime_type.startswith("image/") and len(file_base64) <= 2_000_000
        else None
    )
    rx_id = f"rx-{uuid.uuid4().hex[:8]}"
    now_iso = datetime.now(timezone.utc).isoformat()

    with get_conn(db_path) as conn:
        patient = conn.execute("SELECT id FROM patients WHERE id = ?", (patient_id,)).fetchone()
        if not patient:
            raise ValueError("Patient not found")
        conn.execute(
            """
            INSERT INTO prescriptions (
                id, patient_id, doctor_name, visit_date, file_name, mime_type,
                image_data_url, raw_text, medicines_json, precautions_json,
                follow_up_instructions, extraction_method, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                rx_id,
                patient_id,
                extracted["doctor_name"],
                extracted["visit_date"],
                file_name,
                mime_type,
                image_data_url,
                extracted["raw_text"],
                json.dumps(extracted["medicines"]),
                json.dumps(extracted["precautions"]),
                extracted["follow_up_instructions"],
                extracted["extraction_method"],
                now_iso,
            ),
        )

    indexed_chunks = index_patient_records(patient_id, db_path=db_path)
    return {
        "id": rx_id,
        "patient_id": patient_id,
        "file_name": file_name,
        **extracted,
        "image_data_url": image_data_url,
        "indexed_chunks": indexed_chunks,
        "created_at": now_iso,
    }


def generate_doctor_visit_summary(patient_query: str, db_path: str | None = None) -> dict[str, Any] | None:
    q = (patient_query or "").strip()
    if not q:
        raise ValueError("Patient ID, phone, or ABHA ID is required")

    with get_conn(db_path) as conn:
        patient = conn.execute(
            """
            SELECT * FROM patients
            WHERE LOWER(id) = LOWER(?) OR phone = ? OR LOWER(abha_id) = LOWER(?) OR LOWER(full_name) LIKE LOWER(?)
            LIMIT 1
            """,
            (q, q, q, f"%{q}%"),
        ).fetchone()
        if not patient:
            return None

        pid = patient["id"]
        tests = conn.execute("SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC", (pid,)).fetchall()
        transcripts = conn.execute("SELECT * FROM meeting_transcripts WHERE patient_id = ? ORDER BY created_at DESC", (pid,)).fetchall()
        prescriptions = conn.execute("SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY created_at DESC", (pid,)).fetchall()
        referrals = conn.execute(
            """
            SELECT r.*, d.full_name AS doctor_name
            FROM referrals r LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
            WHERE r.patient_id = ? ORDER BY r.created_at DESC
            """,
            (pid,),
        ).fetchall()
        appointments = conn.execute(
            """
            SELECT a.*, p.diagnostic_center_name
            FROM appointments a LEFT JOIN practitioners p ON a.practitioner_id = p.id
            WHERE a.patient_id = ? ORDER BY a.scheduled_time DESC
            """,
            (pid,),
        ).fetchall()
        consultations = conn.execute(
            """
            SELECT c.*, d.full_name AS doctor_name
            FROM consultations c LEFT JOIN doctors d ON c.doctor_id = d.id
            WHERE c.patient_id = ? ORDER BY c.created_at DESC
            """,
            (pid,),
        ).fetchall()

    parsed_rx = [
        {
            "id": rx["id"],
            "doctor_name": rx["doctor_name"],
            "visit_date": rx["visit_date"],
            "file_name": rx["file_name"],
            "image_data_url": rx["image_data_url"],
            "raw_text": rx["raw_text"],
            "medicines": json.loads(rx["medicines_json"] or "[]"),
            "precautions": json.loads(rx["precautions_json"] or "[]"),
            "follow_up_instructions": rx["follow_up_instructions"],
            "extraction_method": rx["extraction_method"],
        }
        for rx in prescriptions
    ]
    parsed_tests = [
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
    ]

    symptoms = list(dict.fromkeys(s for t in parsed_tests for s in t["symptoms"]))
    prescribed_meds = [
        {**m, "prescribed_on": rx["visit_date"], "doctor": rx["doctor_name"]}
        for rx in parsed_rx
        for m in rx["medicines"]
    ]
    precautions = list(dict.fromkeys(p for rx in parsed_rx for p in rx["precautions"]))
    follow_ups = [f"[Rx {rx['visit_date']}] {rx['follow_up_instructions']}" for rx in parsed_rx if rx["follow_up_instructions"]]
    follow_ups.extend([f"[{t['test_type']} Review] {t['doctor_notes']}" for t in parsed_tests if t["doctor_notes"]])

    current_meds = json.loads(patient["current_medications"] or "[]")
    raw_allergies = (patient["known_allergies"] or "").strip()
    allergy_phrase = (
        f"has documented allergies to {raw_allergies}"
        if raw_allergies and not raw_allergies.lower().startswith("none")
        else "has no known allergies reported"
    )
    narrative = (
        f"{patient['full_name']} (ID: {patient['id']}, Blood Group: {patient['blood_group']}) {allergy_phrase} "
        f"and chronic conditions: {patient['chronic_conditions'] or 'none'}. "
        + (f"Previous visit symptoms/issues: {', '.join(symptoms)}. " if symptoms else "")
        + (
            f"Most recent prescription ({parsed_rx[0]['visit_date']} by {parsed_rx[0]['doctor_name']}) includes "
            f"{', '.join(m['name'] for m in prescribed_meds)}. "
            if prescribed_meds
            else ""
        )
        + (f"Key follow-up: {follow_ups[0]}" if follow_ups else "")
    )

    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "summary_mode": "local_structured_synthesizer",
        "patient": {
            "id": patient["id"],
            "full_name": patient["full_name"],
            "phone": patient["phone"],
            "abha_id": patient["abha_id"],
            "date_of_birth": patient["date_of_birth"],
            "blood_group": patient["blood_group"],
            "known_allergies": patient["known_allergies"],
            "chronic_conditions": patient["chronic_conditions"],
            "current_medications": current_meds,
            "past_surgeries": json.loads(patient["past_surgeries"] or "[]"),
        },
        "executive_summary": narrative,
        "previous_visit_issues": symptoms,
        "prescribed_medicines": prescribed_meds,
        "precautions_and_lifestyle": precautions,
        "follow_up_instructions": follow_ups,
        "diagnostic_tests": parsed_tests,
        "transcripts": [dict(tr) for tr in transcripts],
        "prescriptions": parsed_rx,
        "referrals": [dict(r) for r in referrals],
        "appointments": [dict(a) for a in appointments],
        "consultations": [dict(c) for c in consultations],
    }
