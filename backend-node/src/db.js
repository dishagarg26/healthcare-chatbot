import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getSettings } from './config.js';

const SCHEMA_SQL = `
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
    symptoms TEXT DEFAULT '[]',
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
`;

export function openDb(customPath = null) {
  const dbPath = customPath || getSettings().databasePath;
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  return new DatabaseSync(dbPath);
}

export function initDb(customPath = null) {
  const db = openDb(customPath);
  try {
    db.exec(SCHEMA_SQL);
    const row = db.prepare('SELECT COUNT(*) AS cnt FROM patients').get();
    if (row.cnt === 0) {
      seedDemoData(db);
    }
  } finally {
    db.close();
  }
}

function seedDemoData(db) {
  const insertPatient = db.prepare(`
    INSERT INTO patients (
      id, full_name, phone, abha_id, preferred_language, date_of_birth,
      blood_group, known_allergies, chronic_conditions,
      current_medications, past_surgeries, medical_history
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const patients = [
    [
      'pat-aarav-001',
      'Aarav Sharma',
      '9876543210',
      '14-2901-8834-1102',
      'en',
      '1988-05-14',
      'O+',
      'Penicillin, Dust Mites',
      'Mild Asthma, Hypertension',
      JSON.stringify(['Amlodipine 5mg daily', 'Salbutamol inhaler PRN']),
      JSON.stringify([{ procedure: 'Appendectomy', year: 2016 }]),
      JSON.stringify({
        conditions: [
          { name: 'Mild Asthma', status: 'ACTIVE', diagnosed_on: '2019-03-10' },
          { name: 'Hypertension', status: 'ACTIVE', diagnosed_on: '2022-08-21' },
        ],
      }),
    ],
    [
      'pat-priya-002',
      'Priya Nair',
      '9811223344',
      '27-4410-9921-5508',
      'hi',
      '1979-11-02',
      'B+',
      'Sulfa drugs',
      'Type 2 Diabetes',
      JSON.stringify(['Metformin 500mg BID']),
      JSON.stringify([]),
      JSON.stringify({
        conditions: [{ name: 'Type 2 Diabetes', status: 'ACTIVE', diagnosed_on: '2020-01-15' }],
      }),
    ],
    [
      'pat-rohan-003',
      'Rohan Verma',
      '9900112233',
      '33-7720-1182-9041',
      'en',
      '1995-07-22',
      'A+',
      'None reported',
      'None',
      JSON.stringify([]),
      JSON.stringify([]),
      JSON.stringify({ conditions: [] }),
    ],
  ];
  for (const p of patients) insertPatient.run(...p);

  const insertDoctor = db.prepare(`
    INSERT INTO doctors (
      id, full_name, specialization, hospital_name,
      years_of_experience, is_teleconsult_available, latitude, longitude
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const d of [
    ['doc-mehta-001', 'Ananya Mehta', 'TB', 'AIIMS Chest & TB Clinic, New Delhi', 14, 1, 28.5672, 77.21],
    ['doc-kapoor-002', 'Vikram Kapoor', 'PNEUMONIA', 'Safdarjung Pulmonology Care, New Delhi', 11, 1, 28.568, 77.2059],
    ['doc-iyer-003', 'Kavita Iyer', 'BREAST_CANCER', 'Tata Memorial Oncology Wing, Mumbai', 18, 1, 19.0048, 72.8432],
    ['doc-singh-004', 'Rajeshwar Singh', 'FRACTURE', 'Fortis Orthopedics, Gurugram', 9, 1, 28.4595, 77.0724],
    ['doc-rao-005', 'Suresh Rao', 'GENERAL', 'Apollo Telehealth Hub, Bengaluru', 12, 1, 12.9716, 77.5946],
  ]) {
    insertDoctor.run(...d);
  }

  const insertPrac = db.prepare(`
    INSERT INTO practitioners (
      id, full_name, diagnostic_center_name, center_location,
      services_offered, latitude, longitude
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of [
    ['prac-delhi-001', 'Neha Gupta', 'Swasthya Setu Diagnostics - South Delhi', 'Green Park, New Delhi', JSON.stringify(['TB', 'PNEUMONIA', 'FRACTURE']), 28.5597, 77.2069],
    ['prac-noida-002', 'Amit Tiwari', 'Janata Imaging & Screening Center', 'Sector 18, Noida', JSON.stringify(['TB', 'PNEUMONIA', 'BREAST_CANCER']), 28.5708, 77.326],
    ['prac-mumbai-003', 'Sneha Kulkarni', 'Sahyadri Digital X-Ray Lab', 'Parel, Mumbai', JSON.stringify(['BREAST_CANCER', 'FRACTURE']), 19.0022, 72.8416],
  ]) {
    insertPrac.run(...p);
  }

  const insertTest = db.prepare(`
    INSERT INTO diagnostic_tests (
      id, patient_id, practitioner_id, test_type, status,
      ai_model_name, prediction_label, risk_level, risk_score, confidence,
      symptoms, vitals, doctor_decision, doctor_notes, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const t of [
    [
      'test-tb-101',
      'pat-aarav-001',
      'prac-delhi-001',
      'TB',
      'REFERRED',
      'HybridCNNTransformer-TB',
      'TB',
      'HIGH',
      0.89,
      0.89,
      JSON.stringify(['persistent cough for 3 weeks', 'night sweats', 'mild evening fever']),
      JSON.stringify({ spo2: '95%', temp_f: '100.4', bp: '134/86' }),
      'CONFIRM',
      'Apical opacity noted on Grad-CAM heatmap. Sputum CBNAAT ordered; start isolation precautions.',
      '2026-12-01T09:30:00Z',
    ],
    [
      'test-pneu-102',
      'pat-aarav-001',
      'prac-delhi-001',
      'PNEUMONIA',
      'CLOSED',
      'EfficientNetB0-Pneumonia',
      'Normal',
      'LOW',
      0.14,
      0.86,
      JSON.stringify(['mild wheezing']),
      JSON.stringify({ spo2: '98%', temp_f: '98.6' }),
      'CONFIRM',
      'Follow-up chest radiograph clear of acute consolidation.',
      '2026-10-18T11:15:00Z',
    ],
    [
      'test-bc-201',
      'pat-priya-002',
      'prac-mumbai-003',
      'BREAST_CANCER',
      'AI_DONE',
      'ResNet-Mammogram-v1',
      'Benign',
      'LOW',
      0.18,
      0.82,
      JSON.stringify(['routine annual screening', 'mild localized tenderness']),
      JSON.stringify({ bp: '126/80' }),
      null,
      null,
      '2026-12-10T14:20:00Z',
    ],
    [
      'test-fx-301',
      'pat-rohan-003',
      'prac-delhi-001',
      'FRACTURE',
      'REFERRED',
      'EfficientNetB3-Hairline',
      'Fracture Detected',
      'HIGH',
      0.78,
      0.78,
      JSON.stringify(['right wrist swelling after fall', 'point tenderness over scaphoid']),
      JSON.stringify({ bp: '118/76' }),
      null,
      null,
      '2026-12-12T16:45:00Z',
    ],
  ]) {
    insertTest.run(...t);
  }

  const insertTr = db.prepare(`
    INSERT INTO meeting_transcripts (
      id, patient_id, doctor_id, consultation_date, transcript_text, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const tr of [
    [
      'tr-aarav-001',
      'pat-aarav-001',
      'doc-mehta-001',
      '2026-12-02',
      'Doctor: Good morning Aarav. I reviewed your chest X-ray and Grad-CAM localization.\nPatient: Doctor, I have had a dry cough for three weeks, night sweats, and occasional chest tightness with my asthma.\nDoctor: Your oxygen saturation is 95%. Because you are allergic to Penicillin, we will avoid beta-lactam antibiotics and confirm with a sputum CBNAAT test before starting anti-TB therapy. Continue your Amlodipine 5mg for blood pressure.',
      '2026-12-02T10:30:00Z',
    ],
    [
      'tr-priya-002',
      'pat-priya-002',
      'doc-iyer-003',
      '2026-12-11',
      'Doctor: Priya, your screening mammogram AI score came back low risk and benign.\nPatient: That is a relief. Should I adjust my Metformin?\nDoctor: Continue Metformin 500mg twice daily and repeat screening in 12 months. Report any new lumps immediately.',
      '2026-12-11T15:00:00Z',
    ],
  ]) {
    insertTr.run(...tr);
  }

  const insertRef = db.prepare(`
    INSERT INTO referrals (
      id, test_id, patient_id, referred_to_doctor_id, referred_by_practitioner_id,
      urgency, status, reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of [
    ['ref-001', 'test-tb-101', 'pat-aarav-001', 'doc-mehta-001', 'prac-delhi-001', 'HIGH', 'REVIEWED', 'High TB risk score (0.89) with 3-week cough and night sweats.', '2026-12-01T10:00:00Z'],
    ['ref-002', 'test-fx-301', 'pat-rohan-003', 'doc-singh-004', 'prac-delhi-001', 'HIGH', 'PENDING', 'Suspected hairline scaphoid fracture on wrist X-ray.', '2026-12-12T17:00:00Z'],
  ]) {
    insertRef.run(...r);
  }

  db.prepare(`
    INSERT INTO appointments (
      id, patient_id, practitioner_id, appointment_type, mode,
      scheduled_time, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('appt-001', 'pat-aarav-001', 'prac-delhi-001', 'DIAGNOSTIC', 'IN_PERSON', '2026-12-20T09:30:00Z', 'BOOKED', '2026-12-14T08:00:00Z');

  db.prepare(`
    INSERT INTO consultations (
      id, patient_id, doctor_id, status, scheduled_time, meet_link, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run('cons-001', 'pat-aarav-001', 'doc-mehta-001', 'SCHEDULED', '2026-12-21T11:00:00Z', 'https://meet.google.com/swasthya-tb-review', '2026-12-14T09:00:00Z');
}
