"""SQLite persistence layer and seeded Indian healthcare demo dataset."""

from __future__ import annotations

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
from typing import Iterator

from app.config import settings

SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS patients (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    abha_id TEXT,
    preferred_language TEXT NOT NULL DEFAULT 'en',
    date_of_birth TEXT,
    blood_group TEXT,
    known_allergies TEXT,
    chronic_conditions TEXT,
    current_medications TEXT DEFAULT '[]',
    past_surgeries TEXT DEFAULT '[]',
    medical_history TEXT DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS doctors (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    specialization TEXT NOT NULL,
    hospital_name TEXT NOT NULL,
    years_of_experience INTEGER NOT NULL,
    is_teleconsult_available INTEGER NOT NULL DEFAULT 1,
    latitude REAL,
    longitude REAL
);

CREATE TABLE IF NOT EXISTS practitioners (
    id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    diagnostic_center_name TEXT NOT NULL,
    center_location TEXT NOT NULL,
    services_offered TEXT DEFAULT '[]',
    latitude REAL,
    longitude REAL
);

CREATE TABLE IF NOT EXISTS diagnostic_tests (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    practitioner_id TEXT,
    test_type TEXT NOT NULL,
    status TEXT NOT NULL,
    ai_model_name TEXT,
    prediction_label TEXT,
    risk_level TEXT,
    risk_score REAL,
    confidence REAL,
    symptoms TEXT DEFAULT '{}',
    vitals TEXT DEFAULT '{}',
    doctor_decision TEXT,
    doctor_notes TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS meeting_transcripts (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    doctor_id TEXT,
    consultation_date TEXT NOT NULL,
    transcript_text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS referrals (
    id TEXT PRIMARY KEY,
    test_id TEXT NOT NULL,
    patient_id TEXT NOT NULL,
    referred_to_doctor_id TEXT,
    referred_by_practitioner_id TEXT,
    urgency TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS appointments (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    practitioner_id TEXT NOT NULL,
    appointment_type TEXT NOT NULL DEFAULT 'DIAGNOSTIC',
    mode TEXT NOT NULL DEFAULT 'IN_PERSON',
    scheduled_time TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'BOOKED',
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS consultations (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    doctor_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING',
    scheduled_time TEXT,
    meet_link TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS prescriptions (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    doctor_name TEXT,
    visit_date TEXT NOT NULL,
    file_name TEXT,
    mime_type TEXT,
    image_data_url TEXT,
    raw_text TEXT NOT NULL,
    medicines_json TEXT DEFAULT '[]',
    precautions_json TEXT DEFAULT '[]',
    follow_up_instructions TEXT,
    extraction_method TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (patient_id) REFERENCES patients(id)
);

CREATE TABLE IF NOT EXISTS rag_chunks (
    id TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL,
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rag_chunks_patient ON rag_chunks(patient_id);
"""


def get_db_path() -> str:
    db_path = os.getenv("DATABASE_PATH", settings.database_path)
    if db_path != ":memory:":
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    return db_path


@contextmanager
def get_conn(db_path: str | None = None) -> Iterator[sqlite3.Connection]:
    path = db_path or get_db_path()
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db(db_path: str | None = None) -> None:
    """Create schema if missing and seed initial demo data when empty."""
    with get_conn(db_path) as conn:
        conn.executescript(SCHEMA_SQL)
        count = conn.execute("SELECT COUNT(*) FROM patients").fetchone()[0]
        if count == 0:
            _seed_demo_data(conn)


def _seed_demo_data(conn: sqlite3.Connection) -> None:
    patients = [
        (
            "pat-aarav-001",
            "Aarav Sharma",
            "9876543210",
            "14-2901-8834-1102",
            "en",
            "1988-05-14",
            "O+",
            "Penicillin, Dust Mites",
            "Mild Asthma, Hypertension",
            json.dumps(["Amlodipine 5mg daily", "Salbutamol inhaler PRN"]),
            json.dumps([{"procedure": "Appendectomy", "year": 2016}]),
            json.dumps({
                "conditions": [
                    {"name": "Mild Asthma", "status": "ACTIVE", "diagnosed_on": "2019-03-10"},
                    {"name": "Hypertension", "status": "ACTIVE", "diagnosed_on": "2022-08-21"},
                ]
            }),
        ),
        (
            "pat-priya-002",
            "Priya Nair",
            "9811223344",
            "27-4410-9921-5508",
            "hi",
            "1979-11-02",
            "B+",
            "Sulfa drugs",
            "Type 2 Diabetes",
            json.dumps(["Metformin 500mg BID"]),
            json.dumps([]),
            json.dumps({
                "conditions": [
                    {"name": "Type 2 Diabetes", "status": "ACTIVE", "diagnosed_on": "2020-01-15"}
                ]
            }),
        ),
        (
            "pat-rohan-003",
            "Rohan Verma",
            "9900112233",
            "33-7720-1182-9041",
            "en",
            "1995-07-22",
            "A+",
            "None reported",
            "None",
            json.dumps([]),
            json.dumps([]),
            json.dumps({"conditions": []}),
        ),
    ]
    conn.executemany(
        """
        INSERT INTO patients (
            id, full_name, phone, abha_id, preferred_language, date_of_birth,
            blood_group, known_allergies, chronic_conditions,
            current_medications, past_surgeries, medical_history
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        patients,
    )

    doctors = [
        ("doc-mehta-001", "Ananya Mehta", "TB", "AIIMS Chest & TB Clinic, New Delhi", 14, 1, 28.5672, 77.2100),
        ("doc-kapoor-002", "Vikram Kapoor", "PNEUMONIA", "Safdarjung Pulmonology Care, New Delhi", 11, 1, 28.5680, 77.2059),
        ("doc-iyer-003", "Kavita Iyer", "BREAST_CANCER", "Tata Memorial Oncology Wing, Mumbai", 18, 1, 19.0048, 72.8432),
        ("doc-singh-004", "Rajeshwar Singh", "FRACTURE", "Fortis Orthopedics, Gurugram", 9, 1, 28.4595, 77.0724),
        ("doc-rao-005", "Suresh Rao", "GENERAL", "Apollo Telehealth Hub, Bengaluru", 12, 1, 12.9716, 77.5946),
    ]
    conn.executemany(
        """
        INSERT INTO doctors (
            id, full_name, specialization, hospital_name,
            years_of_experience, is_teleconsult_available, latitude, longitude
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        doctors,
    )

    practitioners = [
        (
            "prac-delhi-001",
            "Neha Gupta",
            "Swasthya Setu Diagnostics - South Delhi",
            "Green Park, New Delhi",
            json.dumps(["TB", "PNEUMONIA", "FRACTURE"]),
            28.5597,
            77.2069,
        ),
        (
            "prac-noida-002",
            "Amit Tiwari",
            "Janata Imaging & Screening Center",
            "Sector 18, Noida",
            json.dumps(["TB", "PNEUMONIA", "BREAST_CANCER"]),
            28.5708,
            77.3260,
        ),
        (
            "prac-mumbai-003",
            "Sneha Kulkarni",
            "Sahyadri Digital X-Ray Lab",
            "Parel, Mumbai",
            json.dumps(["BREAST_CANCER", "FRACTURE"]),
            19.0022,
            72.8416,
        ),
    ]
    conn.executemany(
        """
        INSERT INTO practitioners (
            id, full_name, diagnostic_center_name, center_location,
            services_offered, latitude, longitude
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        practitioners,
    )

    tests = [
        (
            "test-tb-101",
            "pat-aarav-001",
            "prac-delhi-001",
            "TB",
            "REFERRED",
            "HybridCNNTransformer-TB",
            "TB",
            "HIGH",
            0.89,
            0.89,
            json.dumps(["persistent cough for 3 weeks", "night sweats", "mild evening fever"]),
            json.dumps({"spo2": "95%", "temp_f": "100.4", "bp": "134/86"}),
            "CONFIRM",
            "Apical opacity noted on Grad-CAM heatmap. Sputum CBNAAT ordered; start isolation precautions.",
            "2026-12-01T09:30:00Z",
        ),
        (
            "test-pneu-102",
            "pat-aarav-001",
            "prac-delhi-001",
            "PNEUMONIA",
            "CLOSED",
            "EfficientNetB0-Pneumonia",
            "Normal",
            "LOW",
            0.14,
            0.86,
            json.dumps(["mild wheezing"]),
            json.dumps({"spo2": "98%", "temp_f": "98.6"}),
            "CONFIRM",
            "Follow-up chest radiograph clear of acute consolidation.",
            "2026-10-18T11:15:00Z",
        ),
        (
            "test-bc-201",
            "pat-priya-002",
            "prac-mumbai-003",
            "BREAST_CANCER",
            "AI_DONE",
            "ResNet-Mammogram-v1",
            "Benign",
            "LOW",
            0.18,
            0.82,
            json.dumps(["routine annual screening", "mild localized tenderness"]),
            json.dumps({"bp": "126/80"}),
            None,
            None,
            "2026-12-10T14:20:00Z",
        ),
        (
            "test-fx-301",
            "pat-rohan-003",
            "prac-delhi-001",
            "FRACTURE",
            "REFERRED",
            "EfficientNetB3-Hairline",
            "Fracture Detected",
            "HIGH",
            0.78,
            0.78,
            json.dumps(["right wrist swelling after fall", "point tenderness over scaphoid"]),
            json.dumps({"bp": "118/76"}),
            None,
            None,
            "2026-12-12T16:45:00Z",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO diagnostic_tests (
            id, patient_id, practitioner_id, test_type, status,
            ai_model_name, prediction_label, risk_level, risk_score, confidence,
            symptoms, vitals, doctor_decision, doctor_notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        tests,
    )

    transcripts = [
        (
            "tr-aarav-001",
            "pat-aarav-001",
            "doc-mehta-001",
            "2026-12-02",
            (
                "Doctor: Good morning Aarav. I reviewed your chest X-ray and Grad-CAM localization.\n"
                "Patient: Doctor, I have had a dry cough for three weeks, night sweats, and occasional chest tightness with my asthma.\n"
                "Doctor: Your oxygen saturation is 95%. Because you are allergic to Penicillin, we will avoid beta-lactam antibiotics "
                "and confirm with a sputum CBNAAT test before starting anti-TB therapy. Continue your Amlodipine 5mg for blood pressure."
            ),
            "2026-12-02T10:30:00Z",
        ),
        (
            "tr-priya-002",
            "pat-priya-002",
            "doc-iyer-003",
            "2026-12-11",
            (
                "Doctor: Priya, your screening mammogram AI score came back low risk and benign.\n"
                "Patient: That is a relief. Should I adjust my Metformin?\n"
                "Doctor: Continue Metformin 500mg twice daily and repeat screening in 12 months. Report any new lumps immediately."
            ),
            "2026-12-11T15:00:00Z",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO meeting_transcripts (
            id, patient_id, doctor_id, consultation_date, transcript_text, created_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        transcripts,
    )

    referrals = [
        (
            "ref-001",
            "test-tb-101",
            "pat-aarav-001",
            "doc-mehta-001",
            "prac-delhi-001",
            "HIGH",
            "REVIEWED",
            "High TB risk score (0.89) with 3-week cough and night sweats.",
            "2026-12-01T10:00:00Z",
        ),
        (
            "ref-002",
            "test-fx-301",
            "pat-rohan-003",
            "doc-singh-004",
            "prac-delhi-001",
            "HIGH",
            "PENDING",
            "Suspected hairline scaphoid fracture on wrist X-ray.",
            "2026-12-12T17:00:00Z",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO referrals (
            id, test_id, patient_id, referred_to_doctor_id, referred_by_practitioner_id,
            urgency, status, reason, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        referrals,
    )

    appointments = [
        (
            "appt-001",
            "pat-aarav-001",
            "prac-delhi-001",
            "DIAGNOSTIC",
            "IN_PERSON",
            "2026-12-20T09:30:00Z",
            "BOOKED",
            "2026-12-14T08:00:00Z",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO appointments (
            id, patient_id, practitioner_id, appointment_type, mode,
            scheduled_time, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        appointments,
    )

    consultations = [
        (
            "cons-001",
            "pat-aarav-001",
            "doc-mehta-001",
            "SCHEDULED",
            "2026-12-21T11:00:00Z",
            "https://meet.google.com/swasthya-tb-review",
            "2026-12-14T09:00:00Z",
        ),
    ]
    conn.executemany(
        """
        INSERT INTO consultations (
            id, patient_id, doctor_id, status, scheduled_time, meet_link, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        consultations,
    )

    conn.executemany(
        """
        INSERT INTO prescriptions (
            id, patient_id, doctor_name, visit_date, file_name, mime_type,
            image_data_url, raw_text, medicines_json, precautions_json,
            follow_up_instructions, extraction_method, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (
                "rx-aarav-001",
                "pat-aarav-001",
                "Dr. Ananya Mehta",
                "2026-12-02",
                "rx_aarav_dec02.txt",
                "text/plain",
                None,
                "Rx - Dr. Ananya Mehta (AIIMS Chest & TB Clinic)\nDate: 2026-12-02\nSymptoms: 3-week dry cough, night sweats, mild evening fever.\nMedicines:\n1. Tab Amlodipine 5mg - 1 tablet once daily in the morning after breakfast (Continue)\n2. Salbutamol Inhaler 100mcg - 2 puffs as needed for wheezing\n3. Tab Azithromycin 500mg - 1 tablet daily after lunch for 5 days (Avoid Penicillin/Amoxicillin due to allergy)\nPrecautions & Diet:\n- Strictly avoid cold drinks, dusty environments, and smoke exposure.\n- Drink warm fluids and wear a mask around family until sputum CBNAAT report is reviewed.\n- Check blood pressure twice weekly.\nFollow-up: Return after 15 days with sputum CBNAAT report.",
                json.dumps([
                    {"name": "Tab Amlodipine 5mg", "dosage": "1 tablet", "frequency": "Once daily (morning)", "duration": "Ongoing", "notes": "After breakfast"},
                    {"name": "Salbutamol Inhaler 100mcg", "dosage": "2 puffs", "frequency": "As needed (PRN)", "duration": "Ongoing", "notes": "For wheezing/breathlessness"},
                    {"name": "Tab Azithromycin 500mg", "dosage": "1 tablet", "frequency": "Once daily (after lunch)", "duration": "5 days", "notes": "Penicillin-safe alternative"},
                ]),
                json.dumps([
                    "Strictly avoid Penicillin/beta-lactam antibiotics (documented allergy).",
                    "Avoid cold drinks, dust exposure, and smoke.",
                    "Drink warm fluids and wear a mask until sputum CBNAAT review.",
                    "Monitor blood pressure twice weekly.",
                ]),
                "Follow up after 15 days with sputum CBNAAT report.",
                "seeded_clinical_record",
                "2026-12-02T11:00:00Z",
            ),
            (
                "rx-priya-001",
                "pat-priya-002",
                "Dr. Kavita Iyer",
                "2026-12-11",
                "rx_priya_dec11.txt",
                "text/plain",
                None,
                "Rx - Dr. Kavita Iyer\nDate: 2026-12-11\nSymptoms: Routine annual screening, mild localized tenderness.\nMedicines:\n1. Tab Metformin 500mg - 1 tablet twice daily before meals (Continue)\n2. Cap Vitamin D3 60000 IU - 1 capsule once a week after dinner for 8 weeks\nPrecautions & Diet:\n- Low-glycemic diet; avoid refined sugar and late-night snacks.\n- 30 minutes brisk walk daily.\nFollow-up: Repeat annual screening in 12 months; return sooner if new lump appears.",
                json.dumps([
                    {"name": "Tab Metformin 500mg", "dosage": "1 tablet", "frequency": "Twice daily (before meals)", "duration": "Ongoing", "notes": "Continue for Type 2 Diabetes"},
                    {"name": "Cap Vitamin D3 60000 IU", "dosage": "1 capsule", "frequency": "Once weekly (after dinner)", "duration": "8 weeks", "notes": "Take with milk/meal"},
                ]),
                json.dumps([
                    "Follow a low-glycemic diet; avoid refined sugar and late-night snacks.",
                    "Do 30 minutes of brisk walking daily.",
                    "Avoid Sulfa drugs (documented allergy).",
                ]),
                "Repeat screening in 12 months; consult immediately if any new lump appears.",
                "seeded_clinical_record",
                "2026-12-11T15:30:00Z",
            ),
        ],
    )
