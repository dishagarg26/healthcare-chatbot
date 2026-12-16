import React, { useState } from 'react';
import { X, PlusCircle } from 'lucide-react';
import { api } from '../api';

export default function AddRecordModal({ patientId, onClose, onAdded }) {
  const [recordType, setRecordType] = useState('transcript');
  const [transcriptText, setTranscriptText] = useState('');
  const [testType, setTestType] = useState('PNEUMONIA');
  const [predictionLabel, setPredictionLabel] = useState('Pneumonia suspected');
  const [riskLevel, setRiskLevel] = useState('HIGH');
  const [symptoms, setSymptoms] = useState('fever, productive cough');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      if (recordType === 'transcript') {
        await api.addTranscript(patientId, {
          consultation_date: new Date().toISOString().slice(0, 10),
          transcript_text: transcriptText,
        });
      } else {
        await api.addDiagnosticTest(patientId, {
          test_type: testType,
          prediction_label: predictionLabel,
          risk_level: riskLevel,
          confidence: riskLevel === 'HIGH' ? 0.87 : 0.21,
          symptoms: symptoms.split(',').map((s) => s.trim()).filter(Boolean),
          doctor_notes: doctorNotes || null,
        });
      }
      onAdded();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50">
          <h3 className="font-semibold text-slate-800 flex items-center gap-2 text-sm">
            <PlusCircle className="w-4 h-4 text-blue-600" />
            Ingest &amp; Auto-Index Record into RAG
          </h3>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setRecordType('transcript')}
              className={`py-2 rounded-lg border font-medium text-xs ${
                recordType === 'transcript'
                  ? 'bg-blue-50 border-blue-500 text-blue-700'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              Consultation Transcript
            </button>
            <button
              type="button"
              onClick={() => setRecordType('test')}
              className={`py-2 rounded-lg border font-medium text-xs ${
                recordType === 'test'
                  ? 'bg-blue-50 border-blue-500 text-blue-700'
                  : 'border-slate-200 text-slate-600'
              }`}
            >
              Diagnostic Test
            </button>
          </div>

          {recordType === 'transcript' ? (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Transcript Text
              </label>
              <textarea
                rows={4}
                required
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                placeholder="Doctor: How is your breathing today?&#10;Patient: Still having mild wheezing at night..."
                className="w-full border border-slate-300 rounded-lg p-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Test Type</label>
                  <select
                    value={testType}
                    onChange={(e) => setTestType(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                  >
                    <option value="TB">TB</option>
                    <option value="PNEUMONIA">PNEUMONIA</option>
                    <option value="BREAST_CANCER">BREAST_CANCER</option>
                    <option value="FRACTURE">FRACTURE</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Risk Level</label>
                  <select
                    value={riskLevel}
                    onChange={(e) => setRiskLevel(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                  >
                    <option value="LOW">LOW</option>
                    <option value="MODERATE">MODERATE</option>
                    <option value="HIGH">HIGH</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">AI Finding</label>
                <input
                  type="text"
                  required
                  value={predictionLabel}
                  onChange={(e) => setPredictionLabel(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Symptoms (comma-separated)</label>
                <input
                  type="text"
                  value={symptoms}
                  onChange={(e) => setSymptoms(e.target.value)}
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Doctor Notes</label>
                <input
                  type="text"
                  value={doctorNotes}
                  onChange={(e) => setDoctorNotes(e.target.value)}
                  placeholder="Optional doctor review notes"
                  className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs"
                />
              </div>
            </div>
          )}

          {error && <p className="text-xs text-rose-600">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? 'Indexing...' : 'Save & Index'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
