"""Tool-calling Medical Assistant & Dual-Mode Agent (Gemini 2.5 Flash + Local Fallback).

Extracted from `swasthya-setu/backend/chatbot/mcp_server.py` and decoupled from Django ORM.
Supports live tool execution tracing and RAG source attribution for interview inspection.
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import math
import re
from typing import Any, Callable
import uuid

from app.config import settings
from app.db import get_conn
from app.rag import search_rag


def get_haversine_distance(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    earth_radius_km = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    c = 2 * math.atan2(math.sqrt(a), math.sqrt(1 - a))
    return round(earth_radius_km * c, 2)


class AgentToolkit:
    """Patient-scoped tools with execution tracing for Gemini or local agent."""

    def __init__(self, patient_id: str, db_path: str | None = None) -> None:
        self.patient_id = patient_id
        self.db_path = db_path
        self.tool_calls: list[dict[str, Any]] = []
        self.retrieved_sources: list[dict[str, Any]] = []

    def _record(self, name: str, args: dict[str, Any], result: Any) -> str:
        serialized = json.dumps(result, ensure_ascii=False)
        self.tool_calls.append({"tool": name, "args": args, "result": result})
        return serialized

    def get_patient_details(self, patient_id: str | None = None) -> str:
        """Fetches basic profile information, allergies, chronic conditions, and medications."""
        pid = self.patient_id  # Always enforce authenticated/selected patient scope
        with get_conn(self.db_path) as conn:
            row = conn.execute("SELECT * FROM patients WHERE id = ?", (pid,)).fetchone()
        if not row:
            return self._record("get_patient_details", {"patient_id": pid}, {"error": "Patient not found"})
        data = {
            "id": row["id"],
            "name": row["full_name"],
            "date_of_birth": row["date_of_birth"],
            "blood_group": row["blood_group"],
            "known_allergies": row["known_allergies"],
            "chronic_conditions": row["chronic_conditions"],
            "current_medications": json.loads(row["current_medications"] or "[]"),
            "past_surgeries": json.loads(row["past_surgeries"] or "[]"),
            "medical_history": json.loads(row["medical_history"] or "{}"),
        }
        return self._record("get_patient_details", {"patient_id": pid}, data)

    def search_patient_records(self, query: str, patient_id: str | None = None) -> str:
        """Searches patient diagnostic tests, AI results, and consultation transcripts using RAG."""
        pid = self.patient_id
        hits = search_rag(query=query, patient_id=pid, top_k=4, db_path=self.db_path)
        for h in hits:
            if not any(existing["id"] == h["id"] for existing in self.retrieved_sources):
                self.retrieved_sources.append(h)
        payload = {
            "count": len(hits),
            "matches": [
                {
                    "title": h["title"],
                    "source_type": h["source_type"],
                    "score": h["score"],
                    "content": h["content"],
                }
                for h in hits
            ],
        }
        return self._record("search_patient_records", {"patient_id": pid, "query": query}, payload)

    def get_my_appointments(self, patient_id: str | None = None) -> str:
        """Fetches diagnostic appointments and online consultations for the patient."""
        pid = self.patient_id
        with get_conn(self.db_path) as conn:
            appts = conn.execute(
                """
                SELECT a.*, p.diagnostic_center_name, p.center_location
                FROM appointments a
                LEFT JOIN practitioners p ON a.practitioner_id = p.id
                WHERE a.patient_id = ?
                ORDER BY a.scheduled_time DESC
                """,
                (pid,),
            ).fetchall()
            cons = conn.execute(
                """
                SELECT c.*, d.full_name AS doctor_name, d.specialization
                FROM consultations c
                LEFT JOIN doctors d ON c.doctor_id = d.id
                WHERE c.patient_id = ?
                ORDER BY c.created_at DESC
                """,
                (pid,),
            ).fetchall()

        data = {
            "appointments": [
                {
                    "id": a["id"],
                    "center": a["diagnostic_center_name"] or "Unknown",
                    "location": a["center_location"] or "",
                    "scheduled_time": a["scheduled_time"],
                    "status": a["status"],
                    "mode": a["mode"],
                }
                for a in appts
            ],
            "consultations": [
                {
                    "id": c["id"],
                    "doctor": f"Dr. {c['doctor_name']}" if c["doctor_name"] else "Unknown",
                    "specialization": c["specialization"] or "",
                    "scheduled_time": c["scheduled_time"] or "TBD",
                    "status": c["status"],
                    "meet_link": c["meet_link"],
                }
                for c in cons
            ],
        }
        return self._record("get_my_appointments", {"patient_id": pid}, data)

    def book_diagnostic_appointment(
        self,
        practitioner_id: str,
        scheduled_time: str,
        patient_id: str | None = None,
    ) -> str:
        """Books an in-person diagnostic appointment at a diagnostic center (ISO 8601 time)."""
        pid = self.patient_id
        try:
            datetime.fromisoformat(scheduled_time.replace("Z", "+00:00"))
        except ValueError:
            return self._record(
                "book_diagnostic_appointment",
                {"practitioner_id": practitioner_id, "scheduled_time": scheduled_time},
                {"error": "Invalid ISO 8601 time format (e.g. 2026-12-22T10:30:00Z)."},
            )

        with get_conn(self.db_path) as conn:
            prac = conn.execute(
                "SELECT id, diagnostic_center_name FROM practitioners WHERE id = ?",
                (practitioner_id,),
            ).fetchone()
            if not prac:
                return self._record(
                    "book_diagnostic_appointment",
                    {"practitioner_id": practitioner_id, "scheduled_time": scheduled_time},
                    {"error": f"Practitioner '{practitioner_id}' not found."},
                )
            appt_id = f"appt-{uuid.uuid4().hex[:8]}"
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                """
                INSERT INTO appointments (
                    id, patient_id, practitioner_id, appointment_type, mode,
                    scheduled_time, status, created_at
                ) VALUES (?, ?, ?, 'DIAGNOSTIC', 'IN_PERSON', ?, 'BOOKED', ?)
                """,
                (appt_id, pid, practitioner_id, scheduled_time, now_iso),
            )

        result = {
            "success": True,
            "appointment_id": appt_id,
            "center": prac["diagnostic_center_name"],
            "scheduled_time": scheduled_time,
            "status": "BOOKED",
        }
        return self._record(
            "book_diagnostic_appointment",
            {"patient_id": pid, "practitioner_id": practitioner_id, "scheduled_time": scheduled_time},
            result,
        )

    def request_virtual_consultation(
        self,
        doctor_id: str,
        scheduled_time: str,
        patient_id: str | None = None,
    ) -> str:
        """Requests an online virtual consultation with a specialist doctor."""
        pid = self.patient_id
        try:
            datetime.fromisoformat(scheduled_time.replace("Z", "+00:00"))
        except ValueError:
            return self._record(
                "request_virtual_consultation",
                {"doctor_id": doctor_id, "scheduled_time": scheduled_time},
                {"error": "Invalid ISO 8601 time format."},
            )

        with get_conn(self.db_path) as conn:
            doc = conn.execute(
                "SELECT id, full_name FROM doctors WHERE id = ?", (doctor_id,)
            ).fetchone()
            if not doc:
                return self._record(
                    "request_virtual_consultation",
                    {"doctor_id": doctor_id, "scheduled_time": scheduled_time},
                    {"error": f"Doctor '{doctor_id}' not found."},
                )
            cons_id = f"cons-{uuid.uuid4().hex[:8]}"
            now_iso = datetime.now(timezone.utc).isoformat()
            conn.execute(
                """
                INSERT INTO consultations (
                    id, patient_id, doctor_id, status, scheduled_time, meet_link, created_at
                ) VALUES (?, ?, ?, 'PENDING', ?, NULL, ?)
                """,
                (cons_id, pid, doctor_id, scheduled_time, now_iso),
            )

        result = {
            "success": True,
            "consultation_id": cons_id,
            "doctor": f"Dr. {doc['full_name']}",
            "scheduled_time": scheduled_time,
            "status": "PENDING",
        }
        return self._record(
            "request_virtual_consultation",
            {"patient_id": pid, "doctor_id": doctor_id, "scheduled_time": scheduled_time},
            result,
        )

    def find_nearby_doctors(
        self,
        specialization: str = "",
        latitude: float = 0.0,
        longitude: float = 0.0,
    ) -> str:
        """Finds specialist doctors (TB, PNEUMONIA, BREAST_CANCER, FRACTURE, GENERAL) sorted by distance."""
        with get_conn(self.db_path) as conn:
            if specialization:
                rows = conn.execute(
                    "SELECT * FROM doctors WHERE UPPER(specialization) LIKE ?",
                    (f"%{specialization.upper()}%",),
                ).fetchall()
            else:
                rows = conn.execute("SELECT * FROM doctors").fetchall()

        results = []
        for doc in rows:
            dist = None
            if latitude and longitude and doc["latitude"] is not None and doc["longitude"] is not None:
                dist = get_haversine_distance(latitude, longitude, float(doc["latitude"]), float(doc["longitude"]))
            results.append(
                {
                    "doctor_id": doc["id"],
                    "name": f"Dr. {doc['full_name']}",
                    "specialization": doc["specialization"],
                    "hospital": doc["hospital_name"],
                    "experience_years": doc["years_of_experience"],
                    "teleconsult_available": bool(doc["is_teleconsult_available"]),
                    "distance_km": dist,
                }
            )

        if latitude and longitude:
            results.sort(key=lambda d: d["distance_km"] if d["distance_km"] is not None else float("inf"))

        return self._record(
            "find_nearby_doctors",
            {"specialization": specialization, "latitude": latitude, "longitude": longitude},
            {"doctors": results[:10]},
        )

    def find_nearby_practitioners(self, latitude: float = 0.0, longitude: float = 0.0) -> str:
        """Finds diagnostic centers / practitioners sorted by Haversine distance when coordinates exist."""
        with get_conn(self.db_path) as conn:
            rows = conn.execute("SELECT * FROM practitioners").fetchall()

        results = []
        for p in rows:
            dist = None
            if latitude and longitude and p["latitude"] is not None and p["longitude"] is not None:
                dist = get_haversine_distance(latitude, longitude, float(p["latitude"]), float(p["longitude"]))
            results.append(
                {
                    "practitioner_id": p["id"],
                    "center_name": p["diagnostic_center_name"],
                    "location": p["center_location"],
                    "services": json.loads(p["services_offered"] or "[]"),
                    "distance_km": dist,
                }
            )

        if latitude and longitude:
            results.sort(key=lambda item: item["distance_km"] if item["distance_km"] is not None else float("inf"))

        return self._record(
            "find_nearby_practitioners",
            {"latitude": latitude, "longitude": longitude},
            {"practitioners": results[:10]},
        )

    def get_reports_status(self, patient_id: str | None = None) -> str:
        """Fetches diagnostic tests, AI risk findings, and doctor validation status."""
        pid = self.patient_id
        with get_conn(self.db_path) as conn:
            rows = conn.execute(
                "SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC",
                (pid,),
            ).fetchall()

        tests = [
            {
                "test_id": r["id"],
                "test_type": r["test_type"],
                "status": r["status"],
                "prediction_label": r["prediction_label"],
                "risk_level": r["risk_level"],
                "confidence": r["confidence"],
                "doctor_decision": r["doctor_decision"],
                "doctor_notes": r["doctor_notes"],
                "date": r["created_at"],
            }
            for r in rows
        ]
        return self._record("get_reports_status", {"patient_id": pid}, {"tests": tests})

    def get_active_referrals(self, patient_id: str | None = None) -> str:
        """Checks referrals escalated from diagnostic practitioners to specialist doctors."""
        pid = self.patient_id
        with get_conn(self.db_path) as conn:
            rows = conn.execute(
                """
                SELECT r.*, d.full_name AS doctor_name, p.diagnostic_center_name
                FROM referrals r
                LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
                LEFT JOIN practitioners p ON r.referred_by_practitioner_id = p.id
                WHERE r.patient_id = ?
                ORDER BY r.created_at DESC
                """,
                (pid,),
            ).fetchall()

        referrals = [
            {
                "referral_id": r["id"],
                "test_id": r["test_id"],
                "urgency": r["urgency"],
                "status": r["status"],
                "reason": r["reason"],
                "referred_to_doctor": f"Dr. {r['doctor_name']}" if r["doctor_name"] else "Pending",
                "referred_by_center": r["diagnostic_center_name"] or "Unknown",
            }
            for r in rows
        ]
        return self._record("get_active_referrals", {"patient_id": pid}, {"referrals": referrals})

    def get_patient_prescriptions(self, patient_id: str | None = None) -> str:
        """Fetches uploaded prescriptions, prescribed medicines, dosages, precautions, and follow-up advice."""
        pid = self.patient_id
        with get_conn(self.db_path) as conn:
            rows = conn.execute(
                "SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC",
                (pid,),
            ).fetchall()
        prescriptions = [
            {
                "id": rx["id"],
                "doctor_name": rx["doctor_name"],
                "visit_date": rx["visit_date"],
                "file_name": rx["file_name"],
                "medicines": json.loads(rx["medicines_json"] or "[]"),
                "precautions": json.loads(rx["precautions_json"] or "[]"),
                "follow_up_instructions": rx["follow_up_instructions"],
                "extraction_method": rx["extraction_method"],
                "raw_text": rx["raw_text"],
            }
            for rx in rows
        ]
        return self._record("get_patient_prescriptions", {"patient_id": pid}, {"prescriptions": prescriptions})

    def as_gemini_tools(self) -> list[Callable[..., str]]:
        return [
            self.get_patient_details,
            self.search_patient_records,
            self.get_my_appointments,
            self.book_diagnostic_appointment,
            self.request_virtual_consultation,
            self.find_nearby_doctors,
            self.find_nearby_practitioners,
            self.get_reports_status,
            self.get_active_referrals,
            self.get_patient_prescriptions,
        ]


LANGUAGE_NAMES = {
    "en": "English",
    "hi": "Hindi",
    "ta": "Tamil",
    "te": "Telugu",
    "bn": "Bengali",
    "mr": "Marathi",
    "gu": "Gujarati",
    "kn": "Kannada",
    "ml": "Malayalam",
    "pa": "Punjabi",
    "or": "Odia",
    "as": "Assamese",
    "ur": "Urdu",
}


def _run_local_agent(
    toolkit: AgentToolkit,
    message: str,
    latitude: float | None,
    longitude: float | None,
    voice_mode: bool,
) -> str:
    """Deterministic tool-routing agent when running without external GEMINI_API_KEY."""
    q = message.lower()
    lat = latitude or 28.5672
    lon = longitude or 77.2100

    sections: list[str] = []

    # 1. Booking intent
    if any(word in q for word in ["book", "schedule"]) and any(
        word in q for word in ["diagnostic", "center", "centre", "lab", "scan", "appointment"]
    ):
        pracs = json.loads(toolkit.find_nearby_practitioners(lat, lon))["practitioners"]
        if pracs:
            chosen = pracs[0]
            slot = "2026-12-23T10:30:00Z"
            booked = json.loads(toolkit.book_diagnostic_appointment(chosen["practitioner_id"], slot))
            if booked.get("success"):
                sections.append(
                    f"Booked an in-person diagnostic appointment at **{booked['center']}** "
                    f"for `{booked['scheduled_time']}` (Appointment ID: `{booked['appointment_id']}`)."
                )
    elif any(word in q for word in ["book", "request", "schedule"]) and any(
        word in q for word in ["consult", "doctor", "meet", "teleconsult"]
    ):
        spec = _infer_specialization(q)
        docs = json.loads(toolkit.find_nearby_doctors(spec, lat, lon))["doctors"]
        if docs:
            chosen = docs[0]
            slot = "2026-12-24T11:00:00Z"
            req = json.loads(toolkit.request_virtual_consultation(chosen["doctor_id"], slot))
            if req.get("success"):
                sections.append(
                    f"Requested an online consultation with **{req['doctor']}** "
                    f"for `{req['scheduled_time']}` (Status: `{req['status']}`, ID: `{req['consultation_id']}`)."
                )

    # 2. Doctor / Diagnostic center lookup
    if any(word in q for word in ["doctor", "specialist", "pulmonologist", "oncologist", "orthopedic", "nearby"]):
        if "center" in q or "centre" in q or "diagnostic" in q or "lab" in q or "practitioner" in q:
            pracs = json.loads(toolkit.find_nearby_practitioners(lat, lon))["practitioners"]
            lines = [
                f"- **{p['center_name']}** ({p['location']}) — Services: {', '.join(p['services'])}"
                + (f" — `{p['distance_km']} km` away" if p["distance_km"] is not None else "")
                for p in pracs[:3]
            ]
            sections.append("**Nearby Diagnostic Centers:**\n" + "\n".join(lines))
        else:
            spec = _infer_specialization(q)
            docs = json.loads(toolkit.find_nearby_doctors(spec, lat, lon))["doctors"]
            if docs:
                lines = [
                    f"- **{d['name']}** ({d['specialization']}) — {d['hospital']} ({d['experience_years']} yrs exp)"
                    + (f" — `{d['distance_km']} km` away" if d["distance_km"] is not None else "")
                    for d in docs[:3]
                ]
                sections.append("**Recommended Specialists:**\n" + "\n".join(lines))

    # 3. Appointments check
    if (
        any(word in q for word in ["appointment", "schedule", "meet link"])
        or ("consultation" in q and "transcript" not in q)
    ) and not sections:
        appts = json.loads(toolkit.get_my_appointments())
        a_list = appts.get("appointments", [])
        c_list = appts.get("consultations", [])
        lines = []
        for a in a_list:
            lines.append(f"- Diagnostic Visit at **{a['center']}** on `{a['scheduled_time']}` (`{a['status']}`)")
        for c in c_list:
            meet = f" — [Meet Link]({c['meet_link']})" if c.get("meet_link") else ""
            lines.append(f"- Online Consultation with **{c['doctor']}** on `{c['scheduled_time']}` (`{c['status']}`){meet}")
        sections.append("**Your Appointments & Consultations:**\n" + ("\n".join(lines) if lines else "No scheduled appointments found."))

    # 4. Referrals check
    if "referral" in q or "refer" in q or "escalat" in q:
        refs = json.loads(toolkit.get_active_referrals())["referrals"]
        if refs:
            lines = [
                f"- **{r['urgency']}** ({r['status']}) -> **{r['referred_to_doctor']}** from {r['referred_by_center']}: {r['reason']}"
                for r in refs
            ]
            sections.append("**Active Referrals:**\n" + "\n".join(lines))
        else:
            sections.append("**Active Referrals:** No referrals recorded for this patient.")

    # 5. Prescription / Medicines / Precautions / Follow-up
    if any(
        w in q
        for w in [
            "prescri", "rx", "medic", "tablet", "capsule", "pill", "dose",
            "dosage", "precaut", "diet", "avoid", "food", "follow-up", "follow up",
        ]
    ):
        rxs = json.loads(toolkit.get_patient_prescriptions())["prescriptions"]
        if rxs:
            latest = rxs[0]
            med_lines = [
                f"- **{m.get('name')}** — {m.get('dosage', 'As directed')} "
                f"{'(' + m['frequency'] + ')' if m.get('frequency') else ''} "
                f"{'[' + m['duration'] + ']' if m.get('duration') else ''}".strip()
                for m in latest.get("medicines", [])
            ]
            prec_lines = [f"- {p}" for p in latest.get("precautions", [])]
            sections.append(
                f"**From Your Uploaded Prescription ({latest['doctor_name']}, {latest['visit_date']}):**\n"
                + (f"**Medicines & Dosage:**\n" + "\n".join(med_lines) + "\n\n" if med_lines else "")
                + (f"**Precautions & Lifestyle Advice:**\n" + "\n".join(prec_lines) + "\n\n" if prec_lines else "")
                + f"**Follow-Up:** {latest.get('follow_up_instructions') or 'As advised'}"
            )

    # 6. Profile / Allergies / Chronic conditions
    if any(word in q for word in ["allerg", "blood", "chronic", "history", "profile", "surgery", "surgeries"]):
        prof = json.loads(toolkit.get_patient_details())
        if "error" not in prof:
            meds = ", ".join(prof["current_medications"]) or "None"
            sections.append(
                f"**Health Profile ({prof['name']}):**\n"
                f"- **Known Allergies:** {prof['known_allergies']}\n"
                f"- **Chronic Conditions:** {prof['chronic_conditions']}\n"
                f"- **Current Medications:** {meds}\n"
                f"- **Blood Group:** {prof['blood_group']}"
            )

    # 6. Reports status
    if any(word in q for word in ["report", "test", "result", "risk", "xray", "x-ray", "scan", "status"]):
        rep = json.loads(toolkit.get_reports_status())["tests"]
        if rep:
            lines = [
                f"- **{t['test_type']}** (`{t['status']}`) — AI Finding: `{t['prediction_label']}` "
                f"(Risk: **{t['risk_level']}**, Confidence: `{round((t['confidence'] or 0) * 100)}%`) | "
                f"Doctor Decision: `{t['doctor_decision'] or 'Pending'}`"
                for t in rep
            ]
            sections.append("**Diagnostic Test Reports:**\n" + "\n".join(lines))

    # 7. Always run RAG search for clinical / transcript / prescription / symptom questions
    should_search_rag = (
        not sections
        or any(
            word in q
            for word in [
                "symptom", "meeting", "transcript", "doctor say", "note", "cough", "pain",
                "record", "summary", "explain", "prescri", "rx", "medic", "precaut", "diet", "follow",
            ]
        )
    )
    if should_search_rag:
        rag_res = json.loads(toolkit.search_patient_records(message))
        matches = rag_res.get("matches", [])
        if matches:
            snippets = [f"- **[{m['title']}]** *(score {m['score']})*: {m['content']}" for m in matches[:3]]
            sections.append("**Retrieved from Your Medical Records (RAG):**\n" + "\n".join(snippets))
        elif not sections:
            prof = json.loads(toolkit.get_patient_details())
            sections.append(
                f"I searched records for **{prof.get('name', 'the patient')}**, but no specific matching clinical notes were found for \"{message}\". "
                "Try asking about symptoms, allergies, diagnostic test results, consultation transcripts, or nearby doctors."
            )

    reply = "\n\n".join(sections)
    if voice_mode:
        plain = re.sub(r"[*`#\[\]]", "", reply)
        return plain[:380]

    reply += "\n\n> *Assistive AI summary only — always confirm clinical decisions with a qualified doctor.*"
    return reply


def _infer_specialization(text: str) -> str:
    if "tb" in text or "tuberculosis" in text or "cough" in text:
        return "TB"
    if "pneumonia" in text or "lung" in text or "pulmon" in text:
        return "PNEUMONIA"
    if "breast" in text or "mammogram" in text or "oncolog" in text:
        return "BREAST_CANCER"
    if "fracture" in text or "bone" in text or "wrist" in text or "orthopedic" in text:
        return "FRACTURE"
    return ""


def ask_chatbot(
    patient_id: str,
    user_message: str,
    latitude: float | None = None,
    longitude: float | None = None,
    voice_mode: bool = False,
    language_code: str = "en",
    db_path: str | None = None,
) -> dict[str, Any]:
    """Execute the medical RAG + tool-calling assistant and return reply + full trace."""
    toolkit = AgentToolkit(patient_id=patient_id, db_path=db_path)
    language_name = LANGUAGE_NAMES.get(language_code, "English")

    if settings.cloud_llm_enabled:
        try:
            from google import genai
            from google.genai import types

            client = genai.Client(api_key=settings.gemini_api_key)
            loc_str = (
                f"User GPS Latitude={latitude}, Longitude={longitude}. Use these automatically in nearby lookups."
                if latitude and longitude
                else "User GPS coordinates are not provided; pass 0.0 for latitude/longitude if needed."
            )
            sys_instruction = (
                f"You are Swasthya Setu's empathetic medical assistant. "
                f"You are strictly scoped to patient_id='{patient_id}'. Never disclose other patients' data. "
                f"Always cite findings retrieved via tools, and remind the user that AI assists doctors rather than replacing them. "
                f"{loc_str} Respond strictly in {language_name}."
            )
            if voice_mode:
                sys_instruction += " Keep reply under 2 short sentences with no markdown or emojis."

            chat = client.chats.create(
                model=settings.gemini_model,
                config=types.GenerateContentConfig(
                    tools=toolkit.as_gemini_tools(),
                    system_instruction=sys_instruction,
                    temperature=0.3,
                ),
            )
            response = chat.send_message(user_message)
            return {
                "reply": response.text or "No response generated.",
                "mode": "gemini_cloud",
                "tool_calls": toolkit.tool_calls,
                "retrieved_sources": toolkit.retrieved_sources,
            }
        except Exception as exc:
            print(f"[Agent] Gemini cloud failed, falling back to local agent: {exc}")

    reply = _run_local_agent(
        toolkit=toolkit,
        message=user_message,
        latitude=latitude,
        longitude=longitude,
        voice_mode=voice_mode,
    )
    return {
        "reply": reply,
        "mode": "local_hybrid_agent",
        "tool_calls": toolkit.tool_calls,
        "retrieved_sources": toolkit.retrieved_sources,
    }
