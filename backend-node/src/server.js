import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { LANGUAGE_NAMES, askChatbot, getHaversineDistance } from './agent.js';
import { getSettings } from './config.js';
import { initDb, openDb } from './db.js';
import { generateDoctorVisitSummary, saveAndIndexPrescription } from './prescriptions.js';
import { indexAllPatients, indexPatientRecords, searchRag } from './rag.js';

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

export function createAppServer({ dbPath = null } = {}) {
  initDb(dbPath);
  indexAllPatients(dbPath);

  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      return sendJson(res, 204, {});
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      if (req.method === 'GET' && pathname === '/api/health') {
        const s = getSettings();
        const db = openDb(dbPath);
        try {
          const patients = db.prepare('SELECT COUNT(*) AS cnt FROM patients').get().cnt;
          const chunks = db.prepare('SELECT COUNT(*) AS cnt FROM rag_chunks').get().cnt;
          return sendJson(res, 200, {
            status: 'ok',
            runtime: 'node24-sqlite',
            llm_mode: s.geminiApiKey ? 'gemini_cloud' : 'local_hybrid_agent',
            vector_mode: s.geminiApiKey && s.pineconeApiKey ? 'pinecone_gemini' : 'local_hybrid_bm25',
            voice_enabled: Boolean(s.sarvamApiKey),
            patients,
            indexed_chunks: chunks,
            supported_languages: LANGUAGE_NAMES,
          });
        } finally {
          db.close();
        }
      }

      if (req.method === 'GET' && pathname === '/api/patients') {
        const db = openDb(dbPath);
        try {
          const rows = db.prepare('SELECT * FROM patients ORDER BY full_name').all();
          return sendJson(
            res,
            200,
            rows.map((r) => ({
              id: r.id,
              full_name: r.full_name,
              phone: r.phone,
              abha_id: r.abha_id,
              preferred_language: r.preferred_language,
              blood_group: r.blood_group,
              known_allergies: r.known_allergies,
              chronic_conditions: r.chronic_conditions,
            }))
          );
        } finally {
          db.close();
        }
      }

      if (req.method === 'GET' && pathname === '/api/directory') {
        const lat = Number(url.searchParams.get('lat') || 28.5672);
        const lon = Number(url.searchParams.get('lon') || 77.21);
        const db = openDb(dbPath);
        try {
          const doctors = db.prepare('SELECT * FROM doctors').all().map((d) => ({
            ...d,
            is_teleconsult_available: Boolean(d.is_teleconsult_available),
            distance_km:
              d.latitude != null && d.longitude != null
                ? getHaversineDistance(lat, lon, d.latitude, d.longitude)
                : null,
          }));
          const practitioners = db.prepare('SELECT * FROM practitioners').all().map((p) => ({
            ...p,
            services_offered: JSON.parse(p.services_offered || '[]'),
            distance_km:
              p.latitude != null && p.longitude != null
                ? getHaversineDistance(lat, lon, p.latitude, p.longitude)
                : null,
          }));
          doctors.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
          practitioners.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
          return sendJson(res, 200, { doctors, practitioners });
        } finally {
          db.close();
        }
      }

      const recordsMatch = pathname.match(/^\/api\/patients\/([^/]+)\/records$/);
      if (req.method === 'GET' && recordsMatch) {
        const patientId = decodeURIComponent(recordsMatch[1]);
        const db = openDb(dbPath);
        try {
          const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId);
          if (!patient) return sendJson(res, 404, { detail: 'Patient not found' });

          const tests = db.prepare('SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC').all(patientId);
          const transcripts = db.prepare('SELECT * FROM meeting_transcripts WHERE patient_id = ? ORDER BY created_at DESC').all(patientId);
          const referrals = db
            .prepare(
              `SELECT r.*, d.full_name AS doctor_name
               FROM referrals r LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
               WHERE r.patient_id = ? ORDER BY r.created_at DESC`
            )
            .all(patientId);
          const appointments = db
            .prepare(
              `SELECT a.*, p.diagnostic_center_name
               FROM appointments a LEFT JOIN practitioners p ON a.practitioner_id = p.id
               WHERE a.patient_id = ? ORDER BY a.scheduled_time DESC`
            )
            .all(patientId);
          const consultations = db
            .prepare(
              `SELECT c.*, d.full_name AS doctor_name
               FROM consultations c LEFT JOIN doctors d ON c.doctor_id = d.id
               WHERE c.patient_id = ? ORDER BY c.created_at DESC`
            )
            .all(patientId);
          const prescriptions = db
            .prepare('SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC')
            .all(patientId);
          const chunks = db.prepare('SELECT id, source_type, title, content FROM rag_chunks WHERE patient_id = ?').all(patientId);

          return sendJson(res, 200, {
            patient: {
              id: patient.id,
              full_name: patient.full_name,
              phone: patient.phone,
              abha_id: patient.abha_id,
              date_of_birth: patient.date_of_birth,
              blood_group: patient.blood_group,
              known_allergies: patient.known_allergies,
              chronic_conditions: patient.chronic_conditions,
              current_medications: JSON.parse(patient.current_medications || '[]'),
              past_surgeries: JSON.parse(patient.past_surgeries || '[]'),
            },
            diagnostic_tests: tests.map((t) => ({
              ...t,
              symptoms: JSON.parse(t.symptoms || '[]'),
              vitals: JSON.parse(t.vitals || '{}'),
            })),
            transcripts,
            prescriptions: prescriptions.map((rx) => ({
              id: rx.id,
              doctor_name: rx.doctor_name,
              visit_date: rx.visit_date,
              file_name: rx.file_name,
              mime_type: rx.mime_type,
              image_data_url: rx.image_data_url,
              raw_text: rx.raw_text,
              medicines: JSON.parse(rx.medicines_json || '[]'),
              precautions: JSON.parse(rx.precautions_json || '[]'),
              follow_up_instructions: rx.follow_up_instructions,
              extraction_method: rx.extraction_method,
              created_at: rx.created_at,
            })),
            referrals,
            appointments,
            consultations,
            indexed_chunks: chunks,
          });
        } finally {
          db.close();
        }
      }

      const trMatch = pathname.match(/^\/api\/patients\/([^/]+)\/transcripts$/);
      if (req.method === 'POST' && trMatch) {
        const patientId = decodeURIComponent(trMatch[1]);
        const body = await readJsonBody(req);
        if (!body.transcript_text || body.transcript_text.trim().length < 5) {
          return sendJson(res, 400, { detail: 'transcript_text must be at least 5 characters' });
        }
        const db = openDb(dbPath);
        let trId;
        try {
          const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
          if (!patient) return sendJson(res, 404, { detail: 'Patient not found' });
          trId = `tr-${randomUUID().slice(0, 8)}`;
          db.prepare(
            `INSERT INTO meeting_transcripts (
              id, patient_id, doctor_id, consultation_date, transcript_text, created_at
            ) VALUES (?, ?, NULL, ?, ?, ?)`
          ).run(
            trId,
            patientId,
            body.consultation_date || new Date().toISOString().slice(0, 10),
            body.transcript_text.trim(),
            new Date().toISOString()
          );
        } finally {
          db.close();
        }
        const indexedChunks = indexPatientRecords(patientId, dbPath);
        return sendJson(res, 200, {
          id: trId,
          indexed_chunks: indexedChunks,
          message: 'Transcript added and indexed into RAG.',
        });
      }

      const testMatch = pathname.match(/^\/api\/patients\/([^/]+)\/tests$/);
      if (req.method === 'POST' && testMatch) {
        const patientId = decodeURIComponent(testMatch[1]);
        const body = await readJsonBody(req);
        if (!body.test_type || !body.prediction_label || !body.risk_level) {
          return sendJson(res, 400, { detail: 'test_type, prediction_label, and risk_level are required' });
        }
        const db = openDb(dbPath);
        let testId;
        try {
          const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
          if (!patient) return sendJson(res, 404, { detail: 'Patient not found' });
          testId = `test-${randomUUID().slice(0, 8)}`;
          const conf = Number(body.confidence ?? 0.85);
          db.prepare(
            `INSERT INTO diagnostic_tests (
              id, patient_id, practitioner_id, test_type, status,
              ai_model_name, prediction_label, risk_level, risk_score, confidence,
              symptoms, vitals, doctor_decision, doctor_notes, created_at
            ) VALUES (?, ?, 'prac-delhi-001', ?, 'AI_DONE', ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`
          ).run(
            testId,
            patientId,
            body.test_type,
            `SwasthyaAI-${body.test_type}`,
            body.prediction_label,
            body.risk_level,
            conf,
            conf,
            JSON.stringify(Array.isArray(body.symptoms) ? body.symptoms : []),
            body.doctor_notes ? 'CONFIRM' : null,
            body.doctor_notes || null,
            new Date().toISOString()
          );
        } finally {
          db.close();
        }
        const indexedChunks = indexPatientRecords(patientId, dbPath);
        return sendJson(res, 200, {
          id: testId,
          indexed_chunks: indexedChunks,
          message: 'Diagnostic test added and indexed into RAG.',
        });
      }

      if (req.method === 'POST' && pathname === '/api/rag/search') {
        const body = await readJsonBody(req);
        if (!body.patient_id || !body.query) {
          return sendJson(res, 400, { detail: 'patient_id and query are required' });
        }
        const results = await searchRag(body.query, body.patient_id, Number(body.top_k || 4), dbPath);
        return sendJson(res, 200, { patient_id: body.patient_id, query: body.query, results });
      }

      const rxMatch = pathname.match(/^\/api\/patients\/([^/]+)\/prescriptions$/);
      if (req.method === 'POST' && rxMatch) {
        const patientId = decodeURIComponent(rxMatch[1]);
        const body = await readJsonBody(req);
        try {
          const saved = await saveAndIndexPrescription({
            patientId,
            fileName: body.file_name || 'prescription.txt',
            mimeType: body.mime_type || 'text/plain',
            fileBase64: body.file_base64 || '',
            rawText: body.raw_text || '',
            doctorName: body.doctor_name || '',
            visitDate: body.visit_date || '',
            dbPath,
          });
          return sendJson(res, 200, saved);
        } catch (err) {
          const code = err.message === 'Patient not found' ? 404 : 400;
          return sendJson(res, code, { detail: err.message });
        }
      }

      if (req.method === 'GET' && pathname === '/api/doctor/patient-summary') {
        const q = url.searchParams.get('q') || url.searchParams.get('patient_id') || '';
        if (!q.trim()) {
          return sendJson(res, 400, { detail: 'Query parameter q (patient ID, phone, or ABHA ID) is required' });
        }
        const summary = await generateDoctorVisitSummary(q, dbPath);
        if (!summary) {
          return sendJson(res, 404, { detail: `No patient found matching "${q}"` });
        }
        return sendJson(res, 200, summary);
      }

      const reindexMatch = pathname.match(/^\/api\/rag\/reindex\/([^/]+)$/);
      if (req.method === 'POST' && reindexMatch) {
        const patientId = decodeURIComponent(reindexMatch[1]);
        const count = indexPatientRecords(patientId, dbPath);
        if (count === 0) return sendJson(res, 404, { detail: 'Patient not found' });
        return sendJson(res, 200, { patient_id: patientId, indexed_chunks: count });
      }

      if (req.method === 'POST' && pathname === '/api/chatbot/query') {
        const body = await readJsonBody(req);
        if (!body.patient_id || !body.message) {
          return sendJson(res, 400, { detail: 'patient_id and message are required' });
        }
        const db = openDb(dbPath);
        let exists;
        try {
          exists = db.prepare('SELECT 1 FROM patients WHERE id = ?').get(body.patient_id);
        } finally {
          db.close();
        }
        if (!exists) return sendJson(res, 404, { detail: 'Patient not found' });

        const result = await askChatbot({
          patientId: body.patient_id,
          userMessage: body.message,
          latitude: body.latitude ?? null,
          longitude: body.longitude ?? null,
          voiceMode: Boolean(body.voice_mode),
          languageCode: body.language || 'en',
          dbPath,
        });
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { detail: `Route ${req.method} ${pathname} not found` });
    } catch (err) {
      return sendJson(res, 500, { detail: err?.message || 'Internal Server Error' });
    }
  });
}

if (process.argv[1] && process.argv[1].endsWith('server.js')) {
  const port = getSettings().port;
  const server = createAppServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Swasthya Health RAG Node backend listening on http://127.0.0.1:${port}`);
  });
}
