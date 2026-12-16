import { getSettings } from './config.js';
import { openDb } from './db.js';

const MEDICAL_SYNONYMS = {
  allergy: ['allergies', 'allergic', 'penicillin', 'reaction'],
  allergies: ['allergy', 'allergic', 'penicillin'],
  cough: ['respiratory', 'sputum', 'tb', 'tuberculosis', 'pneumonia'],
  breath: ['breathing', 'asthma', 'wheezing', 'spo2', 'oxygen'],
  pain: ['tenderness', 'ache', 'swelling', 'fracture'],
  medicine: ['medication', 'medications', 'amlodipine', 'metformin', 'inhaler'],
  medications: ['medicine', 'medication', 'drug', 'drugs'],
  xray: ['radiograph', 'scan', 'imaging', 'mammogram'],
  doctor: ['review', 'notes', 'consultation', 'transcript'],
  transcript: ['meeting', 'consultation', 'conversation'],
  prescription: ['prescribed', 'rx', 'medicine', 'medicines', 'dosage', 'precaution', 'precautions', 'followup'],
  prescribed: ['prescription', 'rx', 'medicine', 'medicines', 'tablet', 'capsule'],
  dosage: ['dose', 'tablet', 'daily', 'morning', 'night', 'meals', 'frequency'],
  precaution: ['precautions', 'avoid', 'diet', 'lifestyle', 'warning', 'allergy'],
  precautions: ['precaution', 'avoid', 'diet', 'lifestyle', 'warning'],
  diet: ['food', 'avoid', 'drink', 'precautions', 'lifestyle'],
};

export function tokenize(text) {
  const base = (text.toLowerCase().match(/[a-z0-9]+/g) || []);
  const expanded = [...base];
  for (const tok of base) {
    if (MEDICAL_SYNONYMS[tok]) {
      expanded.push(...MEDICAL_SYNONYMS[tok]);
    }
  }
  return expanded;
}

export function chunkText(text, maxChars = 420, overlap = 80) {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const chunks = [];
  let start = 0;
  while (start < cleaned.length) {
    let end = Math.min(cleaned.length, start + maxChars);
    if (end < cleaned.length) {
      const splitAt = Math.max(cleaned.lastIndexOf('. ', end), cleaned.lastIndexOf('\n', end));
      if (splitAt > start + Math.floor(maxChars / 2)) {
        end = splitAt + 1;
      }
    }
    const chunk = cleaned.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= cleaned.length) break;
    let nextStart = Math.max(start + 1, end - overlap);
    const spaceIdx = cleaned.indexOf(' ', nextStart);
    if (spaceIdx !== -1 && spaceIdx < end) {
      nextStart = spaceIdx + 1;
    }
    start = nextStart;
  }
  return chunks;
}

function upsertLocalChunks(db, { patientId, sourceType, sourceId, title, fullText, extraMeta = {} }) {
  db.prepare('DELETE FROM rag_chunks WHERE patient_id = ? AND source_type = ? AND source_id = ?').run(
    patientId,
    sourceType,
    sourceId
  );
  const chunks = chunkText(fullText);
  const created = new Date().toISOString();
  const insert = db.prepare(`
    INSERT INTO rag_chunks (
      id, patient_id, source_type, source_id, title, content, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const records = [];
  chunks.forEach((chunk, idx) => {
    const id = `${sourceType}:${sourceId}:c${idx}`;
    const meta = {
      patient_id: patientId,
      source_type: sourceType,
      source_id: sourceId,
      title,
      chunk_index: idx,
      ...extraMeta,
    };
    insert.run(id, patientId, sourceType, sourceId, title, chunk, JSON.stringify(meta), created);
    records.push({ id, content: chunk, metadata: meta });
  });
  return records;
}

export function indexPatientRecords(patientId, customDbPath = null) {
  const db = openDb(customDbPath);
  try {
    const patient = db.prepare('SELECT * FROM patients WHERE id = ?').get(patientId);
    if (!patient) return 0;

    let total = 0;
    const profileText =
      `Patient Profile for ${patient.full_name}. ` +
      `DOB: ${patient.date_of_birth}. Blood Group: ${patient.blood_group}. ` +
      `Known Allergies: ${patient.known_allergies}. ` +
      `Chronic Conditions: ${patient.chronic_conditions}. ` +
      `Current Medications: ${patient.current_medications}. ` +
      `Past Surgeries: ${patient.past_surgeries}.`;

    total += upsertLocalChunks(db, {
      patientId,
      sourceType: 'patient_profile',
      sourceId: patientId,
      title: `Health Profile - ${patient.full_name}`,
      fullText: profileText,
    }).length;

    const tests = db.prepare('SELECT * FROM diagnostic_tests WHERE patient_id = ?').all(patientId);
    for (const t of tests) {
      const symptoms = JSON.parse(t.symptoms || '[]').join(', ') || 'None';
      const vitals = t.vitals || '{}';
      const testText =
        `Diagnostic Test (${t.test_type}) on ${t.created_at}. ` +
        `Status: ${t.status}. ` +
        `AI Model: ${t.ai_model_name}, Prediction: ${t.prediction_label}, ` +
        `Risk Level: ${t.risk_level} (Score: ${t.risk_score}, Confidence: ${t.confidence}). ` +
        `Reported Symptoms: ${symptoms}. Vitals: ${vitals}. ` +
        `Doctor Decision: ${t.doctor_decision || 'Pending'}. ` +
        `Doctor Clinical Notes: ${t.doctor_notes || 'Awaiting doctor review'}.`;
      total += upsertLocalChunks(db, {
        patientId,
        sourceType: 'diagnostic_test',
        sourceId: t.id,
        title: `${t.test_type} Screening (${t.status})`,
        fullText: testText,
        extraMeta: { test_type: t.test_type, risk_level: t.risk_level },
      }).length;
    }

    const transcripts = db.prepare('SELECT * FROM meeting_transcripts WHERE patient_id = ?').all(patientId);
    for (const tr of transcripts) {
      const trText = `Consultation Transcript on ${tr.consultation_date}:\n${tr.transcript_text}`;
      total += upsertLocalChunks(db, {
        patientId,
        sourceType: 'meeting_transcript',
        sourceId: tr.id,
        title: `Consultation Transcript (${tr.consultation_date})`,
        fullText: trText,
        extraMeta: { consultation_date: tr.consultation_date },
      }).length;
    }

    const prescriptions = db.prepare('SELECT * FROM prescriptions WHERE patient_id = ?').all(patientId);
    for (const rx of prescriptions) {
      const meds = JSON.parse(rx.medicines_json || '[]')
        .map((m) => `${m.name} (${m.dosage || ''} ${m.frequency || ''} ${m.duration || ''} ${m.notes || ''})`.trim())
        .join('; ');
      const precautions = JSON.parse(rx.precautions_json || '[]').join('; ');
      const rxText =
        `Prescription from ${rx.doctor_name || 'Doctor'} on ${rx.visit_date} (File: ${rx.file_name || 'uploaded'}).\n` +
        `Prescribed Medicines & Dosage: ${meds || 'See raw text'}.\n` +
        `Precautions & Dietary/Lifestyle Advice: ${precautions || 'None listed'}.\n` +
        `Follow-up Instructions: ${rx.follow_up_instructions || 'None listed'}.\n` +
        `Raw Prescription Text: ${rx.raw_text}`;
      total += upsertLocalChunks(db, {
        patientId,
        sourceType: 'prescription',
        sourceId: rx.id,
        title: `Prescription - ${rx.doctor_name || 'Doctor'} (${rx.visit_date})`,
        fullText: rxText,
        extraMeta: { visit_date: rx.visit_date, doctor_name: rx.doctor_name },
      }).length;
    }

    return total;
  } finally {
    db.close();
  }
}

export function indexAllPatients(customDbPath = null) {
  const db = openDb(customDbPath);
  let ids = [];
  try {
    ids = db.prepare('SELECT id FROM patients').all().map((r) => r.id);
  } finally {
    db.close();
  }
  return ids.reduce((sum, id) => sum + indexPatientRecords(id, customDbPath), 0);
}

export function localHybridSearch(query, patientId, topK = 4, customDbPath = null) {
  const db = openDb(customDbPath);
  let rows = [];
  try {
    rows = db.prepare('SELECT * FROM rag_chunks WHERE patient_id = ?').all(patientId);
  } finally {
    db.close();
  }

  if (rows.length === 0) return [];
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const docsTokens = rows.map((r) => tokenize(`${r.title} ${r.content}`));
  const numDocs = docsTokens.length;
  const avgDl = docsTokens.reduce((acc, dt) => acc + dt.length, 0) / Math.max(numDocs, 1);

  const df = new Map();
  for (const dt of docsTokens) {
    for (const uniq of new Set(dt)) {
      df.set(uniq, (df.get(uniq) || 0) + 1);
    }
  }

  const queryTf = new Map();
  for (const tok of queryTokens) {
    queryTf.set(tok, (queryTf.get(tok) || 0) + 1);
  }

  const k1 = 1.5;
  const b = 0.75;
  const qLower = query.toLowerCase();
  const scored = [];

  rows.forEach((row, idx) => {
    const dt = docsTokens[idx];
    const tf = new Map();
    for (const tok of dt) tf.set(tok, (tf.get(tok) || 0) + 1);
    const dl = dt.length || 1;

    let bm25 = 0;
    let matches = 0;
    for (const [term, qCount] of queryTf.entries()) {
      const freq = tf.get(term);
      if (!freq) continue;
      matches += 1;
      const docFreq = df.get(term) || 0;
      const idf = Math.log((numDocs - docFreq + 0.5) / (docFreq + 0.5) + 1.0);
      const denom = freq + k1 * (1.0 - b + b * (dl / avgDl));
      bm25 += idf * ((freq * (k1 + 1.0)) / denom) * Math.min(qCount, 2);
    }

    const overlap = matches / Math.max(queryTf.size, 1);
    const phraseBoost = row.content.toLowerCase().includes(qLower) ? 0.25 : 0;
    const rawScore = bm25 * 0.45 + overlap * 0.8 + phraseBoost;
    const score = Number((rawScore / (1.0 + 0.55 * rawScore)).toFixed(4));

    if (score > 0.05) {
      scored.push({
        id: row.id,
        title: row.title,
        source_type: row.source_type,
        source_id: row.source_id,
        content: row.content,
        score,
        _raw: rawScore,
        backend: 'local_hybrid_bm25',
      });
    }
  });

  scored.sort((a, bScore) => bScore._raw - a._raw);
  return scored.slice(0, topK).map(({ _raw, ...rest }) => rest);
}

export async function searchRag(query, patientId, topK = 4, customDbPath = null) {
  const s = getSettings();
  if (s.geminiApiKey && s.pineconeApiKey) {
    // Optional cloud path via REST API when both keys are provided
    try {
      const embRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${s.geminiEmbeddingModel}:embedContent?key=${encodeURIComponent(s.geminiApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: { parts: [{ text: query }] } }),
        }
      );
      if (embRes.ok) {
        const embJson = await embRes.json();
        const values = embJson?.embedding?.values;
        if (Array.isArray(values) && values.length > 0 && process.env.PINECONE_HOST) {
          const pcRes = await fetch(`${process.env.PINECONE_HOST}/query`, {
            method: 'POST',
            headers: {
              'Api-Key': s.pineconeApiKey,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              vector: values,
              topK,
              includeMetadata: true,
              filter: { patient_id: String(patientId) },
            }),
          });
          if (pcRes.ok) {
            const pcJson = await pcRes.json();
            const hits = (pcJson.matches || []).map((m) => ({
              id: m.id,
              title: m.metadata?.title || 'Medical Record',
              source_type: m.metadata?.source_type || 'record',
              source_id: m.metadata?.source_id || '',
              content: m.metadata?.content || '',
              score: Number((m.score || 0).toFixed(4)),
              backend: 'pinecone_gemini',
            }));
            if (hits.length > 0) return hits;
          }
        }
      }
    } catch {
      // Fallback cleanly to local hybrid BM25
    }
  }
  return localHybridSearch(query, patientId, topK, customDbPath);
}
