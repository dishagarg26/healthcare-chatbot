import React, { useEffect, useState } from 'react';
import {
  Search,
  AlertTriangle,
  Pill,
  ShieldAlert,
  CalendarClock,
  Activity,
  FileText,
  Printer,
  Stethoscope,
  Loader2,
  ClipboardList,
} from 'lucide-react';
import { api } from '../api';

export default function DoctorDashboard({ patients }) {
  const [query, setQuery] = useState(patients[0]?.id || 'pat-aarav-001');
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const runLookup = async (targetQuery) => {
    const q = (targetQuery ?? query).trim();
    if (!q) return;
    setLoading(true);
    setError('');
    try {
      const data = await api.getDoctorPatientSummary(q);
      setSummary(data);
    } catch (err) {
      setSummary(null);
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (patients.length > 0 && !summary) {
      const firstId = patients[0].id;
      setQuery(firstId);
      runLookup(firstId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patients]);

  return (
    <div className="flex-1 overflow-y-auto bg-slate-100 p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        {/* Search Bar Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Stethoscope className="w-5 h-5 text-blue-600" />
                Doctor Patient ID Lookup &amp; Automated Visit Summary
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enter a Patient ID, Phone, ABHA ID, or Name to generate an instant pre-consultation handover brief.
              </p>
            </div>
            {summary && (
              <button
                type="button"
                onClick={() => window.print()}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Summary
              </button>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              runLookup();
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Enter Patient ID (e.g. pat-aarav-001), Phone (9876543210), or ABHA ID..."
                className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !query.trim()}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white rounded-xl text-sm font-semibold flex items-center gap-2"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              Generate Summary
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 font-medium">Quick Lookup:</span>
            {patients.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setQuery(p.id);
                  runLookup(p.id);
                }}
                className={`px-2.5 py-1 rounded-full border transition-colors ${
                  summary?.patient?.id === p.id
                    ? 'bg-blue-50 border-blue-500 text-blue-800 font-semibold'
                    : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
                }`}
              >
                {p.id} ({p.full_name})
              </button>
            ))}
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {error}
            </div>
          )}
        </div>

        {/* Summary Report */}
        {summary && (
          <div className="space-y-5">
            {/* Patient Banner & Executive Narrative */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-lg font-bold text-slate-900">{summary.patient.full_name}</h3>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-xs font-mono">
                      {summary.patient.id}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-xs font-semibold">
                      Blood: {summary.patient.blood_group}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-1">
                    DOB: {summary.patient.date_of_birth} • Phone: {summary.patient.phone} • ABHA: {summary.patient.abha_id}
                  </p>
                </div>

                <div className="flex flex-col items-end gap-1.5">
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Allergies: {summary.patient.known_allergies}
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Chronic Conditions: {summary.patient.chronic_conditions}
                  </span>
                </div>
              </div>

              <div className="bg-gradient-to-r from-blue-50 to-teal-50/70 border border-blue-200 rounded-xl p-4">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-900 flex items-center gap-1.5">
                    <ClipboardList className="w-4 h-4 text-blue-700" />
                    Automated Previous-Visit Clinical Summary
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/80 text-blue-800 font-medium border border-blue-200">
                    {summary.summary_mode}
                  </span>
                </div>
                <p className="text-sm text-slate-800 leading-relaxed">{summary.executive_summary}</p>
              </div>
            </div>

            {/* 3-Column Clinical Breakdown */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* Previous Visit Issues */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-3 flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-amber-600" />
                  Previous Symptoms &amp; Issues
                </h4>
                {summary.previous_visit_issues.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">No acute symptoms recorded.</p>
                ) : (
                  <ul className="space-y-2 text-xs text-slate-700">
                    {summary.previous_visit_issues.map((item, idx) => (
                      <li key={idx} className="p-2 rounded-lg bg-amber-50/60 border border-amber-200/70">
                        {item}
                      </li>
                    ))}
                  </ul>
                )}

                {summary.diagnostic_tests.length > 0 && (
                  <div className="mt-4 pt-3 border-t border-slate-100 space-y-2">
                    <div className="text-[11px] font-semibold text-slate-500">Recent Diagnostic Screenings</div>
                    {summary.diagnostic_tests.map((t) => (
                      <div key={t.id} className="p-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs">
                        <div className="flex items-center justify-between font-semibold">
                          <span>{t.test_type}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              t.risk_level === 'HIGH' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {t.prediction_label} ({t.risk_level})
                          </span>
                        </div>
                        {t.doctor_notes && <p className="text-slate-600 mt-1 italic">{t.doctor_notes}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Prescribed Medicines */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-3 flex items-center gap-1.5">
                  <Pill className="w-4 h-4 text-blue-600" />
                  Prescribed Medicines ({summary.prescribed_medicines.length})
                </h4>
                {summary.prescribed_medicines.length === 0 ? (
                  <p className="text-xs text-slate-500 italic">No prescription medicines recorded yet.</p>
                ) : (
                  <div className="space-y-2">
                    {summary.prescribed_medicines.map((m, idx) => (
                      <div key={idx} className="p-2.5 rounded-lg border border-blue-100 bg-blue-50/40 text-xs">
                        <div className="font-semibold text-slate-900">{m.name}</div>
                        <div className="text-slate-600 mt-0.5">
                          {[m.dosage, m.frequency, m.duration].filter(Boolean).join(' • ')}
                        </div>
                        {m.notes && <div className="text-[11px] text-blue-800 mt-0.5">{m.notes}</div>}
                        <div className="text-[10px] text-slate-400 mt-1">
                          {m.doctor} ({m.prescribed_on})
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Follow-up & Precautions */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2.5 flex items-center gap-1.5">
                    <CalendarClock className="w-4 h-4 text-emerald-600" />
                    Follow-Up Instructions
                  </h4>
                  {summary.follow_up_instructions.length === 0 ? (
                    <p className="text-xs text-slate-500 italic">No follow-up notes recorded.</p>
                  ) : (
                    <ul className="space-y-2 text-xs text-slate-700">
                      {summary.follow_up_instructions.map((f, idx) => (
                        <li key={idx} className="p-2.5 rounded-lg bg-emerald-50/60 border border-emerald-200">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div>
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 mb-2 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-rose-600" />
                    Precautions &amp; Lifestyle Advice
                  </h4>
                  {summary.precautions_and_lifestyle.length === 0 ? (
                    <p className="text-xs text-slate-500 italic">None recorded.</p>
                  ) : (
                    <ul className="list-disc pl-4 space-y-1 text-xs text-slate-700">
                      {summary.precautions_and_lifestyle.map((p, idx) => (
                        <li key={idx}>{p}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {/* Uploaded Prescriptions & Transcripts */}
            {(summary.prescriptions.length > 0 || summary.transcripts.length > 0) && (
              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-indigo-600" />
                  Source Prescriptions &amp; Consultation Transcripts
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                  {summary.prescriptions.map((rx) => (
                    <div key={rx.id} className="border border-slate-200 rounded-xl p-3 bg-slate-50 space-y-2">
                      <div className="flex items-center justify-between font-semibold text-slate-800">
                        <span>{rx.doctor_name} ({rx.visit_date})</span>
                        <span className="text-[10px] px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">
                          {rx.extraction_method}
                        </span>
                      </div>
                      {rx.image_data_url && (
                        <img
                          src={rx.image_data_url}
                          alt={rx.file_name}
                          className="max-h-40 rounded-lg border border-slate-200 object-contain bg-white"
                        />
                      )}
                      <pre className="whitespace-pre-wrap font-sans text-slate-700 bg-white p-2.5 rounded-lg border border-slate-200">
                        {rx.raw_text}
                      </pre>
                    </div>
                  ))}
                  {summary.transcripts.map((tr) => (
                    <div key={tr.id} className="border border-slate-200 rounded-xl p-3 bg-amber-50/30 space-y-1.5">
                      <div className="font-semibold text-slate-800">
                        Consultation Transcript ({tr.consultation_date})
                      </div>
                      <p className="whitespace-pre-line text-slate-700 leading-relaxed">{tr.transcript_text}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
