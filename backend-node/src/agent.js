import { randomUUID } from 'node:crypto';
import { getSettings } from './config.js';
import { openDb } from './db.js';
import { searchRag } from './rag.js';

export const LANGUAGE_NAMES = {
  en: 'English',
  hi: 'Hindi',
  ta: 'Tamil',
  te: 'Telugu',
  bn: 'Bengali',
  mr: 'Marathi',
  gu: 'Gujarati',
  kn: 'Kannada',
  ml: 'Malayalam',
  pa: 'Punjabi',
  or: 'Odia',
  as: 'Assamese',
  ur: 'Urdu',
};

export function getHaversineDistance(lat1, lon1, lat2, lon2) {
  const R = 6371.0;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

export class AgentToolkit {
  constructor(patientId, customDbPath = null) {
    this.patientId = patientId;
    this.dbPath = customDbPath;
    this.toolCalls = [];
    this.retrievedSources = [];
  }

  _record(tool, args, result) {
    this.toolCalls.push({ tool, args, result });
    return result;
  }

  getPatientDetails() {
    const db = openDb(this.dbPath);
    try {
      const row = db.prepare('SELECT * FROM patients WHERE id = ?').get(this.patientId);
      if (!row) return this._record('get_patient_details', { patient_id: this.patientId }, { error: 'Patient not found' });
      return this._record(
        'get_patient_details',
        { patient_id: this.patientId },
        {
          id: row.id,
          name: row.full_name,
          date_of_birth: row.date_of_birth,
          blood_group: row.blood_group,
          known_allergies: row.known_allergies,
          chronic_conditions: row.chronic_conditions,
          current_medications: JSON.parse(row.current_medications || '[]'),
          past_surgeries: JSON.parse(row.past_surgeries || '[]'),
          medical_history: JSON.parse(row.medical_history || '{}'),
        }
      );
    } finally {
      db.close();
    }
  }

  async searchPatientRecords({ query }) {
    const hits = await searchRag(query, this.patientId, 4, this.dbPath);
    for (const h of hits) {
      if (!this.retrievedSources.some((x) => x.id === h.id)) {
        this.retrievedSources.push(h);
      }
    }
    return this._record(
      'search_patient_records',
      { patient_id: this.patientId, query },
      {
        count: hits.length,
        matches: hits.map((h) => ({
          title: h.title,
          source_type: h.source_type,
          score: h.score,
          content: h.content,
        })),
      }
    );
  }

  getMyAppointments() {
    const db = openDb(this.dbPath);
    try {
      const appts = db
        .prepare(
          `SELECT a.*, p.diagnostic_center_name, p.center_location
           FROM appointments a
           LEFT JOIN practitioners p ON a.practitioner_id = p.id
           WHERE a.patient_id = ?
           ORDER BY a.scheduled_time DESC`
        )
        .all(this.patientId);
      const cons = db
        .prepare(
          `SELECT c.*, d.full_name AS doctor_name, d.specialization
           FROM consultations c
           LEFT JOIN doctors d ON c.doctor_id = d.id
           WHERE c.patient_id = ?
           ORDER BY c.created_at DESC`
        )
        .all(this.patientId);

      return this._record(
        'get_my_appointments',
        { patient_id: this.patientId },
        {
          appointments: appts.map((a) => ({
            id: a.id,
            center: a.diagnostic_center_name || 'Unknown',
            location: a.center_location || '',
            scheduled_time: a.scheduled_time,
            status: a.status,
            mode: a.mode,
          })),
          consultations: cons.map((c) => ({
            id: c.id,
            doctor: c.doctor_name ? `Dr. ${c.doctor_name}` : 'Unknown',
            specialization: c.specialization || '',
            scheduled_time: c.scheduled_time || 'TBD',
            status: c.status,
            meet_link: c.meet_link,
          })),
        }
      );
    } finally {
      db.close();
    }
  }

  bookDiagnosticAppointment({ practitioner_id, scheduled_time }) {
    if (Number.isNaN(Date.parse(scheduled_time))) {
      return this._record(
        'book_diagnostic_appointment',
        { practitioner_id, scheduled_time },
        { error: 'Invalid ISO 8601 time format.' }
      );
    }
    const db = openDb(this.dbPath);
    try {
      const prac = db.prepare('SELECT id, diagnostic_center_name FROM practitioners WHERE id = ?').get(practitioner_id);
      if (!prac) {
        return this._record(
          'book_diagnostic_appointment',
          { practitioner_id, scheduled_time },
          { error: `Practitioner '${practitioner_id}' not found.` }
        );
      }
      const apptId = `appt-${randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO appointments (
          id, patient_id, practitioner_id, appointment_type, mode,
          scheduled_time, status, created_at
        ) VALUES (?, ?, ?, 'DIAGNOSTIC', 'IN_PERSON', ?, 'BOOKED', ?)`
      ).run(apptId, this.patientId, practitioner_id, scheduled_time, nowIso);

      return this._record(
        'book_diagnostic_appointment',
        { patient_id: this.patientId, practitioner_id, scheduled_time },
        {
          success: true,
          appointment_id: apptId,
          center: prac.diagnostic_center_name,
          scheduled_time,
          status: 'BOOKED',
        }
      );
    } finally {
      db.close();
    }
  }

  requestVirtualConsultation({ doctor_id, scheduled_time }) {
    if (Number.isNaN(Date.parse(scheduled_time))) {
      return this._record(
        'request_virtual_consultation',
        { doctor_id, scheduled_time },
        { error: 'Invalid ISO 8601 time format.' }
      );
    }
    const db = openDb(this.dbPath);
    try {
      const doc = db.prepare('SELECT id, full_name FROM doctors WHERE id = ?').get(doctor_id);
      if (!doc) {
        return this._record(
          'request_virtual_consultation',
          { doctor_id, scheduled_time },
          { error: `Doctor '${doctor_id}' not found.` }
        );
      }
      const consId = `cons-${randomUUID().slice(0, 8)}`;
      const nowIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO consultations (
          id, patient_id, doctor_id, status, scheduled_time, meet_link, created_at
        ) VALUES (?, ?, ?, 'PENDING', ?, NULL, ?)`
      ).run(consId, this.patientId, doctor_id, scheduled_time, nowIso);

      return this._record(
        'request_virtual_consultation',
        { patient_id: this.patientId, doctor_id, scheduled_time },
        {
          success: true,
          consultation_id: consId,
          doctor: `Dr. ${doc.full_name}`,
          scheduled_time,
          status: 'PENDING',
        }
      );
    } finally {
      db.close();
    }
  }

  findNearbyDoctors({ specialization = '', latitude = 0, longitude = 0 } = {}) {
    const db = openDb(this.dbPath);
    try {
      const rows = specialization
        ? db.prepare('SELECT * FROM doctors WHERE UPPER(specialization) LIKE ?').all(`%${specialization.toUpperCase()}%`)
        : db.prepare('SELECT * FROM doctors').all();

      const results = rows.map((doc) => ({
        doctor_id: doc.id,
        name: `Dr. ${doc.full_name}`,
        specialization: doc.specialization,
        hospital: doc.hospital_name,
        experience_years: doc.years_of_experience,
        teleconsult_available: Boolean(doc.is_teleconsult_available),
        distance_km:
          latitude && longitude && doc.latitude != null && doc.longitude != null
            ? getHaversineDistance(latitude, longitude, doc.latitude, doc.longitude)
            : null,
      }));
      if (latitude && longitude) {
        results.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
      }
      return this._record(
        'find_nearby_doctors',
        { specialization, latitude, longitude },
        { doctors: results.slice(0, 10) }
      );
    } finally {
      db.close();
    }
  }

  findNearbyPractitioners({ latitude = 0, longitude = 0 } = {}) {
    const db = openDb(this.dbPath);
    try {
      const rows = db.prepare('SELECT * FROM practitioners').all();
      const results = rows.map((p) => ({
        practitioner_id: p.id,
        center_name: p.diagnostic_center_name,
        location: p.center_location,
        services: JSON.parse(p.services_offered || '[]'),
        distance_km:
          latitude && longitude && p.latitude != null && p.longitude != null
            ? getHaversineDistance(latitude, longitude, p.latitude, p.longitude)
            : null,
      }));
      if (latitude && longitude) {
        results.sort((a, b) => (a.distance_km ?? Infinity) - (b.distance_km ?? Infinity));
      }
      return this._record(
        'find_nearby_practitioners',
        { latitude, longitude },
        { practitioners: results.slice(0, 10) }
      );
    } finally {
      db.close();
    }
  }

  getReportsStatus() {
    const db = openDb(this.dbPath);
    try {
      const rows = db
        .prepare('SELECT * FROM diagnostic_tests WHERE patient_id = ? ORDER BY created_at DESC')
        .all(this.patientId);
      return this._record(
        'get_reports_status',
        { patient_id: this.patientId },
        {
          tests: rows.map((r) => ({
            test_id: r.id,
            test_type: r.test_type,
            status: r.status,
            prediction_label: r.prediction_label,
            risk_level: r.risk_level,
            confidence: r.confidence,
            doctor_decision: r.doctor_decision,
            doctor_notes: r.doctor_notes,
            date: r.created_at,
          })),
        }
      );
    } finally {
      db.close();
    }
  }

  getActiveReferrals() {
    const db = openDb(this.dbPath);
    try {
      const rows = db
        .prepare(
          `SELECT r.*, d.full_name AS doctor_name, p.diagnostic_center_name
           FROM referrals r
           LEFT JOIN doctors d ON r.referred_to_doctor_id = d.id
           LEFT JOIN practitioners p ON r.referred_by_practitioner_id = p.id
           WHERE r.patient_id = ?
           ORDER BY r.created_at DESC`
        )
        .all(this.patientId);
      return this._record(
        'get_active_referrals',
        { patient_id: this.patientId },
        {
          referrals: rows.map((r) => ({
            referral_id: r.id,
            test_id: r.test_id,
            urgency: r.urgency,
            status: r.status,
            reason: r.reason,
            referred_to_doctor: r.doctor_name ? `Dr. ${r.doctor_name}` : 'Pending',
            referred_by_center: r.diagnostic_center_name || 'Unknown',
          })),
        }
      );
    } finally {
      db.close();
    }
  }

  getPatientPrescriptions() {
    const db = openDb(this.dbPath);
    try {
      const rows = db
        .prepare('SELECT * FROM prescriptions WHERE patient_id = ? ORDER BY visit_date DESC, created_at DESC')
        .all(this.patientId);
      return this._record(
        'get_patient_prescriptions',
        { patient_id: this.patientId },
        {
          prescriptions: rows.map((rx) => ({
            id: rx.id,
            doctor_name: rx.doctor_name,
            visit_date: rx.visit_date,
            file_name: rx.file_name,
            medicines: JSON.parse(rx.medicines_json || '[]'),
            precautions: JSON.parse(rx.precautions_json || '[]'),
            follow_up_instructions: rx.follow_up_instructions,
            extraction_method: rx.extraction_method,
            raw_text: rx.raw_text,
          })),
        }
      );
    } finally {
      db.close();
    }
  }
}

function inferSpecialization(text) {
  if (text.includes('tb') || text.includes('tuberculosis') || text.includes('cough')) return 'TB';
  if (text.includes('pneumonia') || text.includes('lung') || text.includes('pulmon')) return 'PNEUMONIA';
  if (text.includes('breast') || text.includes('mammogram') || text.includes('oncolog')) return 'BREAST_CANCER';
  if (text.includes('fracture') || text.includes('bone') || text.includes('wrist') || text.includes('orthopedic')) return 'FRACTURE';
  return '';
}

async function runLocalAgent(toolkit, message, latitude, longitude, voiceMode) {
  const q = message.toLowerCase();
  const lat = latitude || 28.5672;
  const lon = longitude || 77.21;
  const sections = [];

  if (
    (q.includes('book') || q.includes('schedule')) &&
    (q.includes('diagnostic') || q.includes('center') || q.includes('centre') || q.includes('lab') || q.includes('scan') || q.includes('appointment'))
  ) {
    const { practitioners } = toolkit.findNearbyPractitioners({ latitude: lat, longitude: lon });
    if (practitioners.length > 0) {
      const chosen = practitioners[0];
      const booked = toolkit.bookDiagnosticAppointment({
        practitioner_id: chosen.practitioner_id,
        scheduled_time: '2026-12-23T10:30:00Z',
      });
      if (booked.success) {
        sections.push(
          `Booked an in-person diagnostic appointment at **${booked.center}** for \`${booked.scheduled_time}\` (Appointment ID: \`${booked.appointment_id}\`).`
        );
      }
    }
  } else if (
    (q.includes('book') || q.includes('request') || q.includes('schedule')) &&
    (q.includes('consult') || q.includes('doctor') || q.includes('meet') || q.includes('teleconsult'))
  ) {
    const spec = inferSpecialization(q);
    const { doctors } = toolkit.findNearbyDoctors({ specialization: spec, latitude: lat, longitude: lon });
    if (doctors.length > 0) {
      const chosen = doctors[0];
      const req = toolkit.requestVirtualConsultation({
        doctor_id: chosen.doctor_id,
        scheduled_time: '2026-12-24T11:00:00Z',
      });
      if (req.success) {
        sections.push(
          `Requested an online consultation with **${req.doctor}** for \`${req.scheduled_time}\` (Status: \`${req.status}\`, ID: \`${req.consultation_id}\`).`
        );
      }
    }
  }

  if (q.includes('doctor') || q.includes('specialist') || q.includes('pulmonologist') || q.includes('oncologist') || q.includes('orthopedic') || q.includes('nearby')) {
    if (q.includes('center') || q.includes('centre') || q.includes('diagnostic') || q.includes('lab') || q.includes('practitioner')) {
      const { practitioners } = toolkit.findNearbyPractitioners({ latitude: lat, longitude: lon });
      const lines = practitioners.slice(0, 3).map(
        (p) =>
          `- **${p.center_name}** (${p.location}) — Services: ${p.services.join(', ')}` +
          (p.distance_km != null ? ` — \`${p.distance_km} km\` away` : '')
      );
      sections.push('**Nearby Diagnostic Centers:**\n' + lines.join('\n'));
    } else {
      const spec = inferSpecialization(q);
      const { doctors } = toolkit.findNearbyDoctors({ specialization: spec, latitude: lat, longitude: lon });
      if (doctors.length > 0) {
        const lines = doctors.slice(0, 3).map(
          (d) =>
            `- **${d.name}** (${d.specialization}) — ${d.hospital} (${d.experience_years} yrs exp)` +
            (d.distance_km != null ? ` — \`${d.distance_km} km\` away` : '')
        );
        sections.push('**Recommended Specialists:**\n' + lines.join('\n'));
      }
    }
  }

  if (
    (q.includes('appointment') || q.includes('schedule') || q.includes('meet link') || (q.includes('consultation') && !q.includes('transcript'))) &&
    sections.length === 0
  ) {
    const appts = toolkit.getMyAppointments();
    const lines = [
      ...appts.appointments.map((a) => `- Diagnostic Visit at **${a.center}** on \`${a.scheduled_time}\` (\`${a.status}\`)`),
      ...appts.consultations.map(
        (c) =>
          `- Online Consultation with **${c.doctor}** on \`${c.scheduled_time}\` (\`${c.status}\`)` +
          (c.meet_link ? ` — [Meet Link](${c.meet_link})` : '')
      ),
    ];
    sections.push('**Your Appointments & Consultations:**\n' + (lines.length ? lines.join('\n') : 'No scheduled appointments found.'));
  }

  if (q.includes('referral') || q.includes('refer') || q.includes('escalat')) {
    const { referrals } = toolkit.getActiveReferrals();
    if (referrals.length > 0) {
      const lines = referrals.map(
        (r) => `- **${r.urgency}** (${r.status}) -> **${r.referred_to_doctor}** from ${r.referred_by_center}: ${r.reason}`
      );
      sections.push('**Active Referrals:**\n' + lines.join('\n'));
    } else {
      sections.push('**Active Referrals:** No referrals recorded for this patient.');
    }
  }

  if (
    ['prescri', 'rx', 'medic', 'tablet', 'capsule', 'pill', 'dose', 'dosage', 'precaut', 'diet', 'avoid', 'food', 'follow-up', 'follow up'].some(
      (w) => q.includes(w)
    )
  ) {
    const { prescriptions } = toolkit.getPatientPrescriptions();
    if (prescriptions.length > 0) {
      const latest = prescriptions[0];
      const medsLines = (latest.medicines || []).map(
        (m) => `- **${m.name}** — ${m.dosage || 'As directed'} ${m.frequency ? `(${m.frequency})` : ''} ${m.duration ? `[${m.duration}]` : ''} ${m.notes ? `— *${m.notes}*` : ''}`.trim()
      );
      const precLines = (latest.precautions || []).map((p) => `- ${p}`);
      sections.push(
        `**From Your Uploaded Prescription (${latest.doctor_name}, ${latest.visit_date}):**\n` +
          (medsLines.length ? `**Medicines & Dosage:**\n${medsLines.join('\n')}\n\n` : '') +
          (precLines.length ? `**Precautions & Lifestyle Advice:**\n${precLines.join('\n')}\n\n` : '') +
          `**Follow-Up:** ${latest.follow_up_instructions || 'As advised'}`
      );
    }
  }

  if (['allerg', 'blood', 'chronic', 'history', 'profile', 'surger'].some((w) => q.includes(w))) {
    const prof = toolkit.getPatientDetails();
    if (!prof.error) {
      const meds = (prof.current_medications || []).join(', ') || 'None';
      sections.push(
        `**Health Profile (${prof.name}):**\n` +
          `- **Known Allergies:** ${prof.known_allergies}\n` +
          `- **Chronic Conditions:** ${prof.chronic_conditions}\n` +
          `- **Current Medications:** ${meds}\n` +
          `- **Blood Group:** ${prof.blood_group}`
      );
    }
  }

  if (['report', 'test', 'result', 'risk', 'xray', 'x-ray', 'scan', 'status'].some((w) => q.includes(w))) {
    const { tests } = toolkit.getReportsStatus();
    if (tests.length > 0) {
      const lines = tests.map(
        (t) =>
          `- **${t.test_type}** (\`${t.status}\`) — AI Finding: \`${t.prediction_label}\` (Risk: **${t.risk_level}**, Confidence: \`${Math.round((t.confidence || 0) * 100)}%\`) | Doctor Decision: \`${t.doctor_decision || 'Pending'}\``
      );
      sections.push('**Diagnostic Test Reports:**\n' + lines.join('\n'));
    }
  }

  const shouldSearchRag =
    sections.length === 0 ||
    [
      'symptom', 'meeting', 'transcript', 'doctor say', 'note', 'cough', 'pain',
      'record', 'summary', 'explain', 'prescri', 'rx', 'medic', 'precaut', 'diet', 'follow',
    ].some((w) => q.includes(w));

  if (shouldSearchRag) {
    const ragRes = await toolkit.searchPatientRecords({ query: message });
    if (ragRes.matches.length > 0) {
      const snippets = ragRes.matches.slice(0, 3).map((m) => `- **[${m.title}]** *(score ${m.score})*: ${m.content}`);
      sections.push('**Retrieved from Your Medical Records (RAG):**\n' + snippets.join('\n'));
    } else if (sections.length === 0) {
      const prof = toolkit.getPatientDetails();
      sections.push(
        `I searched records for **${prof.name || 'the patient'}**, but no specific matching clinical notes were found for "${message}". Try asking about symptoms, allergies, diagnostic tests, consultation transcripts, or nearby doctors.`
      );
    }
  }

  let reply = sections.join('\n\n');
  if (voiceMode) {
    return reply.replace(/[*`#[\]]/g, '').slice(0, 380);
  }
  reply += '\n\n> *Assistive AI summary only — always confirm clinical decisions with a qualified doctor.*';
  return reply;
}

const GEMINI_TOOLS = [
  {
    functionDeclarations: [
      { name: 'get_patient_details', description: 'Fetches profile, allergies, chronic conditions, and medications for the active patient.' },
      {
        name: 'search_patient_records',
        description: 'Searches diagnostic tests and consultation transcripts using RAG.',
        parameters: { type: 'OBJECT', properties: { query: { type: 'STRING' } }, required: ['query'] },
      },
      { name: 'get_my_appointments', description: 'Fetches diagnostic appointments and online consultations.' },
      {
        name: 'book_diagnostic_appointment',
        description: 'Books an in-person diagnostic appointment.',
        parameters: {
          type: 'OBJECT',
          properties: { practitioner_id: { type: 'STRING' }, scheduled_time: { type: 'STRING' } },
          required: ['practitioner_id', 'scheduled_time'],
        },
      },
      {
        name: 'request_virtual_consultation',
        description: 'Requests an online doctor consultation.',
        parameters: {
          type: 'OBJECT',
          properties: { doctor_id: { type: 'STRING' }, scheduled_time: { type: 'STRING' } },
          required: ['doctor_id', 'scheduled_time'],
        },
      },
      {
        name: 'find_nearby_doctors',
        description: 'Finds specialist doctors sorted by distance.',
        parameters: {
          type: 'OBJECT',
          properties: { specialization: { type: 'STRING' }, latitude: { type: 'NUMBER' }, longitude: { type: 'NUMBER' } },
        },
      },
      {
        name: 'find_nearby_practitioners',
        description: 'Finds nearby diagnostic centers sorted by distance.',
        parameters: {
          type: 'OBJECT',
          properties: { latitude: { type: 'NUMBER' }, longitude: { type: 'NUMBER' } },
        },
      },
      { name: 'get_reports_status', description: 'Fetches diagnostic tests and AI risk status.' },
      { name: 'get_active_referrals', description: 'Fetches specialist referrals.' },
      { name: 'get_patient_prescriptions', description: 'Fetches uploaded handwritten/digital prescriptions, medicines, dosages, precautions, and follow-up instructions.' },
    ],
  },
];

async function executeToolCall(toolkit, name, args = {}) {
  switch (name) {
    case 'get_patient_details':
      return toolkit.getPatientDetails();
    case 'search_patient_records':
      return toolkit.searchPatientRecords(args);
    case 'get_my_appointments':
      return toolkit.getMyAppointments();
    case 'book_diagnostic_appointment':
      return toolkit.bookDiagnosticAppointment(args);
    case 'request_virtual_consultation':
      return toolkit.requestVirtualConsultation(args);
    case 'find_nearby_doctors':
      return toolkit.findNearbyDoctors(args);
    case 'find_nearby_practitioners':
      return toolkit.findNearbyPractitioners(args);
    case 'get_reports_status':
      return toolkit.getReportsStatus();
    case 'get_active_referrals':
      return toolkit.getActiveReferrals();
    case 'get_patient_prescriptions':
      return toolkit.getPatientPrescriptions();
    default:
      return { error: `Unknown tool ${name}` };
  }
}

export async function askChatbot({
  patientId,
  userMessage,
  latitude = null,
  longitude = null,
  voiceMode = false,
  languageCode = 'en',
  dbPath = null,
}) {
  const toolkit = new AgentToolkit(patientId, dbPath);
  const s = getSettings();
  const languageName = LANGUAGE_NAMES[languageCode] || 'English';

  if (s.geminiApiKey) {
    try {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${s.geminiModel}:generateContent?key=${encodeURIComponent(s.geminiApiKey)}`;
      const locStr =
        latitude && longitude
          ? `User GPS Latitude=${latitude}, Longitude=${longitude}.`
          : 'User GPS coordinates not provided; pass 0.0 if needed.';
      const sysInstruction =
        `You are Swasthya Setu's empathetic medical assistant strictly scoped to patient_id='${patientId}'. ` +
        `Never disclose other patients' data. Always cite findings retrieved via tools. ${locStr} Respond strictly in ${languageName}.` +
        (voiceMode ? ' Keep reply under 2 short sentences with no markdown.' : '');

      const contents = [{ role: 'user', parts: [{ text: userMessage }] }];
      for (let step = 0; step < 5; step += 1) {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: sysInstruction }] },
            contents,
            tools: GEMINI_TOOLS,
            generationConfig: { temperature: 0.3 },
          }),
        });
        if (!res.ok) break;
        const json = await res.json();
        const candidate = json?.candidates?.[0]?.content;
        if (!candidate?.parts) break;

        contents.push(candidate);
        const fnCalls = candidate.parts.filter((p) => p.functionCall);
        if (fnCalls.length === 0) {
          const text = candidate.parts.map((p) => p.text || '').join('').trim();
          if (text) {
            return {
              reply: text,
              mode: 'gemini_cloud',
              tool_calls: toolkit.toolCalls,
              retrieved_sources: toolkit.retrievedSources,
            };
          }
          break;
        }

        const fnResponses = [];
        for (const part of fnCalls) {
          const { name, args } = part.functionCall;
          const result = await executeToolCall(toolkit, name, args || {});
          fnResponses.push({
            functionResponse: { name, response: { result } },
          });
        }
        contents.push({ role: 'user', parts: fnResponses });
      }
    } catch {
      // Fallback cleanly to local agent
    }
  }

  const reply = await runLocalAgent(toolkit, userMessage, latitude, longitude, voiceMode);
  return {
    reply,
    mode: 'local_hybrid_agent',
    tool_calls: toolkit.toolCalls,
    retrieved_sources: toolkit.retrievedSources,
  };
}
