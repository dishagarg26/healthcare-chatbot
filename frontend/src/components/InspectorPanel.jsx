import React, { useState } from 'react';
import {
  Wrench,
  FileSearch,
  Database,
  Search,
  Activity,
  FileText,
  Calendar,
  AlertTriangle,
  Building2,
  Stethoscope,
  MapPin,
  Pill,
} from 'lucide-react';
import { api } from '../api';

export default function InspectorPanel({ patientId, records, lastTrace, directory }) {
  const [activeTab, setActiveTab] = useState('trace');
  const [ragQuery, setRagQuery] = useState('');
  const [ragHits, setRagHits] = useState(null);
  const [searching, setSearching] = useState(false);

  const handleDirectSearch = async (e) => {
    e.preventDefault();
    if (!ragQuery.trim() || !patientId) return;
    setSearching(true);
    try {
      const data = await api.ragSearch({ patient_id: patientId, query: ragQuery.trim(), top_k: 4 });
      setRagHits(data.results || []);
    } catch {
      setRagHits([]);
    } finally {
      setSearching(false);
    }
  };

  return (
    <aside className="flex flex-col bg-white border-l border-slate-200 h-full overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80">
        <h2 className="text-sm font-semibold text-slate-800">RAG &amp; Tool Inspector</h2>
        <p className="text-xs text-slate-500">Live execution trace, vector chunks, EHR &amp; directory</p>
      </div>

      <div className="grid grid-cols-4 border-b border-slate-200 text-[11px] font-medium">
        {[
          { id: 'trace', label: 'Trace', icon: Wrench },
          { id: 'ehr', label: 'EHR Data', icon: Database },
          { id: 'search', label: 'RAG Probe', icon: FileSearch },
          { id: 'network', label: 'Care Net', icon: Building2 },
        ].map(({ id, label, icon }) => {
          const IconComponent = icon;
          return (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`flex items-center justify-center gap-1 py-2.5 border-b-2 transition-colors ${
                activeTab === id
                  ? 'border-blue-600 text-blue-700 bg-blue-50/60'
                  : 'border-transparent text-slate-600 hover:bg-slate-50'
              }`}
            >
              <IconComponent className="w-3.5 h-3.5" />
              {label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {activeTab === 'trace' && (
          <>
            {!lastTrace ? (
              <div className="text-slate-500 bg-slate-50 border border-dashed border-slate-200 rounded-xl p-4 text-center">
                Send a message or click a sample prompt to inspect live tool calls, arguments, and retrieved RAG chunks.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between bg-slate-100 rounded-lg px-3 py-2">
                  <span className="font-medium text-slate-700">Agent Mode</span>
                  <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-semibold">
                    {lastTrace.mode}
                  </span>
                </div>

                <div>
                  <h3 className="font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                    <Wrench className="w-3.5 h-3.5 text-blue-600" />
                    Tool Invocations ({lastTrace.tool_calls?.length || 0})
                  </h3>
                  <div className="space-y-2">
                    {(lastTrace.tool_calls || []).map((tc, i) => (
                      <div key={i} className="border border-slate-200 rounded-lg p-2.5 bg-slate-50">
                        <div className="font-mono font-semibold text-blue-700">{tc.tool}()</div>
                        <div className="text-[11px] text-slate-500 mt-1 font-mono break-all">
                          args: {JSON.stringify(tc.args)}
                        </div>
                        <pre className="mt-1.5 p-2 bg-white border border-slate-200 rounded text-[11px] overflow-x-auto max-h-36 text-slate-700">
                          {JSON.stringify(tc.result, null, 2)}
                        </pre>
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <h3 className="font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                    <FileSearch className="w-3.5 h-3.5 text-emerald-600" />
                    Retrieved RAG Chunks ({lastTrace.retrieved_sources?.length || 0})
                  </h3>
                  {(!lastTrace.retrieved_sources || lastTrace.retrieved_sources.length === 0) ? (
                    <p className="text-slate-500 italic">Structured tools answered this turn directly.</p>
                  ) : (
                    <div className="space-y-2">
                      {lastTrace.retrieved_sources.map((src) => (
                        <div key={src.id} className="border border-emerald-200 bg-emerald-50/40 rounded-lg p-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-emerald-900">{src.title}</span>
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono text-[10px]">
                              {src.score}
                            </span>
                          </div>
                          <p className="mt-1 text-slate-700 leading-relaxed">{src.content}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}

        {activeTab === 'ehr' && records && (
          <div className="space-y-4">
            <div className="border border-slate-200 rounded-lg p-3 bg-slate-50 space-y-1">
              <div className="font-semibold text-slate-800 text-sm">{records.patient.full_name}</div>
              <div className="text-slate-600">
                ABHA: {records.patient.abha_id} | Blood: {records.patient.blood_group}
              </div>
              <div className="text-rose-700 font-medium flex items-center gap-1 pt-1">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                Allergies: {records.patient.known_allergies}
              </div>
              <div className="text-slate-600">Conditions: {records.patient.chronic_conditions}</div>
              {records.patient.current_medications?.length > 0 && (
                <div className="text-slate-600">
                  Meds: {records.patient.current_medications.join(', ')}
                </div>
              )}
            </div>

            <div>
              <h3 className="font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-indigo-600" />
                Diagnostic Tests ({records.diagnostic_tests.length})
              </h3>
              <div className="space-y-2">
                {records.diagnostic_tests.map((t) => (
                  <div key={t.id} className="border border-slate-200 rounded-lg p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">{t.test_type}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          t.risk_level === 'HIGH'
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {t.risk_level} ({Math.round((t.confidence || 0) * 100)}%)
                      </span>
                    </div>
                    <div className="text-slate-600 mt-1">
                      AI: {t.prediction_label} | Status: {t.status}
                    </div>
                    {t.doctor_notes && (
                      <div className="text-slate-700 mt-1 italic">&ldquo;{t.doctor_notes}&rdquo;</div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Pill className="w-3.5 h-3.5 text-blue-600" />
                Prescriptions ({records.prescriptions?.length || 0})
              </h3>
              <div className="space-y-2">
                {(records.prescriptions || []).map((rx) => (
                  <div key={rx.id} className="border border-blue-200 rounded-lg p-2.5 bg-blue-50/30">
                    <div className="flex items-center justify-between font-semibold text-slate-800">
                      <span>{rx.doctor_name}</span>
                      <span className="text-[10px] text-slate-500">{rx.visit_date}</span>
                    </div>
                    <div className="text-slate-600 mt-1">
                      {rx.medicines?.length || 0} medicines • {rx.precautions?.length || 0} precautions
                    </div>
                    {rx.follow_up_instructions && (
                      <div className="text-[11px] text-emerald-700 mt-1">
                        Follow-up: {rx.follow_up_instructions}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-amber-600" />
                Consultation Transcripts ({records.transcripts.length})
              </h3>
              <div className="space-y-2">
                {records.transcripts.map((tr) => (
                  <div key={tr.id} className="border border-slate-200 rounded-lg p-2.5 bg-amber-50/30">
                    <div className="font-semibold text-slate-700">{tr.consultation_date}</div>
                    <p className="text-slate-600 mt-1 whitespace-pre-line">{tr.transcript_text}</p>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-blue-600" />
                Appointments ({records.appointments.length}) &amp; Consults ({records.consultations.length})
              </h3>
              <div className="space-y-1.5">
                {records.appointments.map((a) => (
                  <div key={a.id} className="border border-slate-200 rounded p-2">
                    <span className="font-medium">{a.diagnostic_center_name}</span> — {a.scheduled_time} ({a.status})
                  </div>
                ))}
                {records.consultations.map((c) => (
                  <div key={c.id} className="border border-slate-200 rounded p-2">
                    <span className="font-medium">Dr. {c.doctor_name}</span> — {c.scheduled_time} ({c.status})
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'search' && (
          <div className="space-y-3">
            <p className="text-slate-600">
              Query the patient-isolated RAG index directly to verify chunk retrieval &amp; BM25/vector scoring.
            </p>
            <form onSubmit={handleDirectSearch} className="flex gap-1.5">
              <input
                type="text"
                value={ragQuery}
                onChange={(e) => setRagQuery(e.target.value)}
                placeholder="e.g. chest pain, penicillin, sputum..."
                className="flex-1 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={searching}
                className="px-3 py-1.5 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1"
              >
                <Search className="w-3.5 h-3.5" />
                Run
              </button>
            </form>

            {ragHits && (
              <div className="space-y-2">
                {ragHits.length === 0 ? (
                  <p className="text-slate-500 italic">No matching chunks found for this patient.</p>
                ) : (
                  ragHits.map((hit) => (
                    <div key={hit.id} className="border border-slate-200 rounded-lg p-2.5 bg-slate-50">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-800">{hit.title}</span>
                        <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-800">
                          {hit.score}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-700">{hit.content}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'network' && (
          <div className="space-y-4">
            <div>
              <h3 className="font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                <Stethoscope className="w-3.5 h-3.5 text-blue-600" />
                Specialist Doctors ({directory?.doctors?.length || 0})
              </h3>
              <div className="space-y-2">
                {(directory?.doctors || []).map((d) => (
                  <div key={d.id} className="border border-slate-200 rounded-lg p-2.5 bg-slate-50">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-800">Dr. {d.full_name}</span>
                      <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-semibold">
                        {d.specialization}
                      </span>
                    </div>
                    <div className="text-slate-600 mt-1">{d.hospital_name}</div>
                    <div className="text-slate-500 mt-1 flex items-center justify-between">
                      <span>{d.years_of_experience} yrs exp</span>
                      {d.distance_km != null && (
                        <span className="flex items-center gap-0.5 text-blue-700 font-medium">
                          <MapPin className="w-3 h-3" /> {d.distance_km} km
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h3 className="font-semibold text-slate-700 mb-2 flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                Diagnostic Centers ({directory?.practitioners?.length || 0})
              </h3>
              <div className="space-y-2">
                {(directory?.practitioners || []).map((p) => (
                  <div key={p.id} className="border border-slate-200 rounded-lg p-2.5 bg-slate-50">
                    <div className="font-semibold text-slate-800">{p.diagnostic_center_name}</div>
                    <div className="text-slate-600 mt-0.5">{p.center_location}</div>
                    <div className="flex flex-wrap gap-1 mt-1.5">
                      {p.services_offered.map((s) => (
                        <span key={s} className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">
                          {s}
                        </span>
                      ))}
                    </div>
                    {p.distance_km != null && (
                      <div className="text-blue-700 font-medium mt-1 flex items-center gap-0.5">
                        <MapPin className="w-3 h-3" /> {p.distance_km} km away
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
