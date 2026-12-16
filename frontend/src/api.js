const API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';

async function request(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.detail || data.error || `Request failed (${response.status})`);
  }
  return data;
}

export const api = {
  getHealth: () => request('/health'),
  listPatients: () => request('/patients'),
  getDirectory: (lat, lon) => request(`/directory?lat=${lat}&lon=${lon}`),
  getPatientRecords: (patientId) => request(`/patients/${patientId}/records`),
  addTranscript: (patientId, payload) =>
    request(`/patients/${patientId}/transcripts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  addDiagnosticTest: (patientId, payload) =>
    request(`/patients/${patientId}/tests`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  uploadPrescription: (patientId, payload) =>
    request(`/patients/${patientId}/prescriptions`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getDoctorPatientSummary: (query) =>
    request(`/doctor/patient-summary?q=${encodeURIComponent(query)}`),
  ragSearch: (payload) =>
    request('/rag/search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  queryChatbot: (payload) =>
    request('/chatbot/query', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
};
