import { randomUUID } from 'node:crypto';
import { getSettings } from './config.js';
import { openDb } from './db.js';
import { indexPatientRecords } from './rag.js';

export function parsePrescriptionTextLocally(rawText, defaults = {}) {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let doctorName = defaults.doctor_name || '';
  let visitDate = defaults.visit_date || new Date().toISOString().slice(0, 10);
  const medicines = [];
  const precautions = [];
  let followUp = '';
  let section = '';

  const medPrefixRe = /^(?:\d+[.)]\s*|[-*]\s*)?(?:tab\.?|tablet|cap\.?|capsule|syp\.?|syrup|inj\.?|inhaler|drop|drops|oint\.?)\b/i;

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (!doctorName && (lower.startsWith('rx') || lower.includes('dr.'))) {
      const m = line.match(/dr\.?\s+[a-z][a-z\s.]{2,40}/i);
      if (m) doctorName = m[0].trim();
    }
    const dateMatch = line.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (dateMatch) visitDate = dateMatch[1];

    if (lower.startsWith('medicine') || lower.startsWith('rx:')) {
      section = 'meds';
      continue;
    }
    if (lower.includes('precaution') || lower.includes('diet') || lower.includes('advice') || lower.includes('lifestyle')) {
      section = 'precautions';
      continue;
    }
    if (lower.startsWith('follow-up') || lower.startsWith('follow up') || lower.startsWith('review after')) {
      followUp = line.replace(/^follow[-\s]?up:\s*/i, '').trim();
      section = 'followup';
      continue;
    }

    const cleanLine = line.replace(/^(\d+[.)]\s*|[-*]\s*)/, '').trim();
    if (section === 'meds' || medPrefixRe.test(line)) {
      const parts = cleanLine.split(/\s+-\s+|\s+—\s+/);
      medicines.push({
        name: parts[0]?.trim() || cleanLine,
        dosage: parts[1]?.trim() || 'As prescribed',
        frequency: parts[2]?.trim() || '',
        duration: '',
        notes: parts.slice(3).join(' - ').trim(),
      });
    } else if (
      section === 'precautions' ||
      lower.includes('avoid') ||
      lower.includes('drink') ||
      lower.includes('diet') ||
      lower.includes('rest') ||
      lower.includes('monitor') ||
      lower.includes('walk')
    ) {
      precautions.push(cleanLine);
    } else if (lower.includes('follow up') || lower.includes('follow-up') || lower.includes('days') && lower.includes('return')) {
      followUp = followUp ? `${followUp} ${cleanLine}` : cleanLine;
    }
  }

  return {
    doctor_name: doctorName || 'Attending Physician',
    visit_date: visitDate,
    medicines,
    precautions,
    follow_up_instructions: followUp || 'Follow up as advised by your physician.',
    raw_text: String(rawText || '').trim(),
  };
}

export async function extractPrescriptionContent({
  fileBase64 = '',
  mimeType = '',
  fileName = '',
  rawText = '',
  doctorName = '',
  visitDate = '',
}) {
  const s = getSettings();
  let decodedText = String(rawText || '').trim();

  // Extract readable text directly for text-based uploads if rawText wasn't explicitly supplied
  if (!decodedText && fileBase64 && (mimeType.startsWith('text/') || mimeType.includes('json') || /\.(txt|md|csv|json)$/i.test(fileName))) {
    decodedText = Buffer.from(fileBase64, 'base64').toString('utf8').trim();
  }

  if (s.geminiApiKey && fileBase64) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${s.geminiModel}:generateContent?key=${encodeURIComponent(s.geminiApiKey)}`;
      const prompt =
        'You are a clinical OCR and prescription extraction engine. Read this handwritten or printed prescription carefully and return ONLY valid JSON with keys: ' +
        '"doctor_name" (string), "visit_date" (YYYY-MM-DD string), "raw_text" (verbatim transcription of all text), ' +
        '"medicines" (array of {name, dosage, frequency, duration, notes}), ' +
        '"precautions" (array of strings for dietary, lifestyle, and allergy precautions), ' +
        '"follow_up_instructions" (string).';

      const parts = [{ text: prompt }];
      if (mimeType.startsWith('image/') || mimeType === 'application/pdf') {
        parts.push({ inlineData: { mimeType, data: fileBase64 } });
      } else if (decodedText) {
        parts.push({ text: `Document text:\n${decodedText}` });
      }

      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts }],
          generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const textOut = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const parsed = JSON.parse(textOut);
        return {
          doctor_name: parsed.doctor_name || doctorName || 'Attending Physician',
          visit_date: parsed.visit_date || visitDate || new Date().toISOString().slice(0, 10),
          raw_text: parsed.raw_text || decodedText || '(Extracted via Gemini Vision)',
          medicines: Array.isArray(parsed.medicines) ? parsed.medicines : [],
          precautions: Array.isArray(parsed.precautions) ? parsed.precautions : [],
          follow_up_instructions: parsed.follow_up_instructions || 'Follow up as advised.',
          extraction_method: 'gemini_vision_ocr',
        };
      }
    } catch {
      // Fall through to local parser cleanly
    }
  }

  if (!decodedText) {
    throw new Error(
      'Image OCR requires GEMINI_API_KEY in backend/.env, or include the prescription text/notes in the review box before saving.'
    );
  }

  const local = parsePrescriptionTextLocally(decodedText, {
    doctor_name: doctorName,
    visit_date: visitDate,
  });
  return {
    ...local,
    extraction_method: fileBase64 && mimeType.startsWith('image/') ? 'image_with_local_review_parser' : 'local_text_parser',
  };
}

export async function saveAndIndexPrescription({
  patientId,
  fileName = 'prescription.txt',
  mimeType = 'text/plain',
  fileBase64 = '',
  rawText = '',
  doctorName = '',
  visitDate = '',
  dbPath = null,
}) {
  const extracted = await extractPrescriptionContent({
    fileBase64,
    mimeType,
    fileName,
    rawText,
    doctorName,
    visitDate,
  });

  const imageDataUrl =
    fileBase64 && mimeType.startsWith('image/') && fileBase64.length <= 2_000_000
      ? `data:${mimeType};base64,${fileBase64}`
      : null;

  const rxId = `rx-${randomUUID().slice(0, 8)}`;
  const nowIso = new Date().toISOString();
  const db = openDb(dbPath);
  try {
    const patient = db.prepare('SELECT id FROM patients WHERE id = ?').get(patientId);
    if (!patient) {
      throw new Error('Patient not found');
    }
    db.prepare(
      `INSERT INTO prescriptions (
        id, patient_id, doctor_name, visit_date, file_name, mime_type,
        image_data_url, raw_text, medicines_json, precautions_json,
        follow_up_instructions, extraction_method, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      rxId,
      patientId,
      extracted.doctor_name,
      extracted.visit_date,
      fileName,
      mimeType,
      imageDataUrl,
      extracted.raw_text,
      JSON.stringify(extracted.medicines),
      JSON.stringify(extracted.precautions),
      extracted.follow_up_instructions,
      extracted.extraction_method,
      nowIso
    );
  } finally {
    db.close();
  }

  const indexedChunks = indexPatientRecords(patientId, dbPath);
  return {
    id: rxId,
    patient_id: patientId,
    file_name: fileName,
    ...extracted,
    image_data_url: imageDataUrl,
    indexed_chunks: indexedChunks,
    created_at: nowIso,
  };
}

export async function generateDoctorVisitSummary(patientQuery, dbPath = null) {
  const q = String(patientQuery || '').trim();
  if (!q) throw new Error('Patient ID, phone, or ABHA ID is required');

  const db = openDb(dbPath);
  let patient;
  let tests;
  let transcripts;
  let prescriptions;
  let referrals;
  let appointments;
  let consultations;

  try {
    patient = db
      .prepare(
        `SELECT * FROM patients
         WHERE LOWER(id) = LOWER(?) OR phone = ? OR LOWER(abha_id) = LOWER(?) OR LOWER(full_name) LIKE LOWER(?)
         LIMIT 1`
      )
      .get(q, q, q, `%${q}%`);

    if (!patient) return null;

    const pid = patient.id;
    tests = db.prepare('SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC').all(pid);
    transcripts = db.prepare('SELECT * FROM meeting_transcripts WHERE patient_id = ? ORDER BY created_at DESC').all(pid);
    prescriptions = db.prepare('SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY created_at DESC').all(pid);
    referrals = db
      .prepare(
        `SELECT r.*, d.full_name AS doctor_name
         FROM referrals r LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
         WHERE r.patient_id = ? ORDER BY r.created_at DESC`
      )
      .all(pid);
    appointments = db
      .prepare(
        `SELECT a.*, p.diagnostic_center_name
         FROM appointments a LEFT JOIN practitioners p ON a.practitioner_id = p.id
         WHERE a.patient_id = ? ORDER BY a.scheduled_time DESC`
      )
      .all(pid);
    consultations = db
      .prepare(
        `SELECT c.*, d.full_name AS doctor_name
         FROM consultations c LEFT JOIN doctors d ON c.doctor_id = d.id
         WHERE c.patient_id = ? ORDER BY c.created_at DESC`
      )
      .all(pid);
  } finally {
    db.close();
  }

  const parsedPrescriptions = prescriptions.map((rx) => ({
    id: rx.id,
    doctor_name: rx.doctor_name,
    visit_date: rx.visit_date,
    file_name: rx.file_name,
    image_data_url: rx.image_data_url,
    raw_text: rx.raw_text,
    medicines: JSON.parse(rx.medicines_json || '[]'),
    precautions: JSON.parse(rx.precautions_json || '[]'),
    follow_up_instructions: rx.follow_up_instructions,
    extraction_method: rx.extraction_method,
  }));

  const parsedTests = tests.map((t) => ({
    id: t.id,
    test_type: t.test_type,
    status: t.status,
    prediction_label: t.prediction_label,
    risk_level: t.risk_level,
    confidence: t.confidence,
    symptoms: JSON.parse(t.symptoms || '[]'),
    vitals: JSON.parse(t.vitals || '{}'),
    doctor_decision: t.doctor_decision,
    doctor_notes: t.doctor_notes,
    created_at: t.created_at,
  }));

  const symptomsSet = new Set();
  for (const t of parsedTests) {
    for (const s of t.symptoms) symptomsSet.add(s);
  }
  const latestRx = parsedPrescriptions[0];
  const latestTest = parsedTests[0];
  const latestTranscript = transcripts[0];

  const prescribedMedicines =
    parsedPrescriptions.flatMap((rx) =>
      rx.medicines.map((m) => ({ ...m, prescribed_on: rx.visit_date, doctor: rx.doctor_name }))
    );

  const followUpList = [];
  for (const rx of parsedPrescriptions) {
    if (rx.follow_up_instructions) {
      followUpList.push(`[Rx ${rx.visit_date}] ${rx.follow_up_instructions}`);
    }
  }
  for (const t of parsedTests) {
    if (t.doctor_notes) {
      followUpList.push(`[${t.test_type} Review] ${t.doctor_notes}`);
    }
  }

  const precautionsList = [...new Set(parsedPrescriptions.flatMap((rx) => rx.precautions))];
  const currentMeds = JSON.parse(patient.current_medications || '[]');

  const allergyText =
    patient.known_allergies && !/^none/i.test(patient.known_allergies.trim())
      ? `has documented allergies to ${patient.known_allergies}`
      : 'has no known allergies reported';
  let summaryNarrative =
    `${patient.full_name} (ID: ${patient.id}, Blood Group: ${patient.blood_group}) ${allergyText} ` +
    `and chronic conditions: ${patient.chronic_conditions || 'none'}. ` +
    (symptomsSet.size > 0
      ? `Previous visit symptoms/issues: ${[...symptomsSet].join(', ')}. `
      : 'No acute symptoms logged in prior tests. ') +
    (prescribedMedicines.length > 0
      ? `Most recent prescription (${latestRx.visit_date} by ${latestRx.doctor_name}) includes ${prescribedMedicines.map((m) => m.name).join(', ')}. `
      : currentMeds.length > 0
        ? `Active medications: ${currentMeds.join(', ')}. `
        : '') +
    (latestTest
      ? `Latest screening: ${latestTest.test_type} (${latestTest.prediction_label}, ${latestTest.risk_level} risk). `
      : '') +
    (followUpList[0] ? `Key follow-up: ${followUpList[0]}` : '');

  const s = getSettings();
  let summaryMode = 'local_structured_synthesizer';
  if (s.geminiApiKey) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${s.geminiModel}:generateContent?key=${encodeURIComponent(s.geminiApiKey)}`;
      const contextPayload = {
        patient: {
          name: patient.full_name,
          allergies: patient.known_allergies,
          chronic_conditions: patient.chronic_conditions,
          current_medications: currentMeds,
        },
        symptoms: [...symptomsSet],
        latest_test: latestTest || null,
        latest_transcript: latestTranscript?.transcript_text || null,
        prescriptions: parsedPrescriptions.map((r) => ({
          date: r.visit_date,
          doctor: r.doctor_name,
          medicines: r.medicines,
          precautions: r.precautions,
          follow_up: r.follow_up_instructions,
        })),
      };
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text:
                    'Write a crisp 3-4 sentence clinical handover summary for an attending doctor reviewing a returning patient. ' +
                    'Highlight allergies, prior visit symptoms, prescribed medicines, and follow-up plan based strictly on this JSON:\n' +
                    JSON.stringify(contextPayload),
                },
              ],
            },
          ],
          generationConfig: { temperature: 0.2 },
        }),
      });
      if (res.ok) {
        const json = await res.json();
        const aiText = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (aiText) {
          summaryNarrative = aiText;
          summaryMode = 'gemini_clinical_summary';
        }
      }
    } catch {
      // Keep deterministic local summary
    }
  }

  return {
    generated_at: new Date().toISOString(),
    summary_mode: summaryMode,
    patient: {
      id: patient.id,
      full_name: patient.full_name,
      phone: patient.phone,
      abha_id: patient.abha_id,
      date_of_birth: patient.date_of_birth,
      blood_group: patient.blood_group,
      known_allergies: patient.known_allergies,
      chronic_conditions: patient.chronic_conditions,
      current_medications: currentMeds,
      past_surgeries: JSON.parse(patient.past_surgeries || '[]'),
    },
    executive_summary: summaryNarrative,
    previous_visit_issues: [...symptomsSet],
    prescribed_medicines: prescribedMedicines,
    precautions_and_lifestyle: precautionsList,
    follow_up_instructions: followUpList,
    diagnostic_tests: parsedTests,
    transcripts,
    prescriptions: parsedPrescriptions,
    referrals,
    appointments,
    consultations,
  };
}
