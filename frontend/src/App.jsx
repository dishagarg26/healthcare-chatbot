import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  Bot,
  User,
  Send,
  Plus,
  ShieldCheck,
  MapPin,
  Sparkles,
  Stethoscope,
  Loader2,
  Trash2,
  Wrench,
  FileSearch,
  AlertCircle,
  Upload,
  ClipboardList,
  MessageSquareHeart,
} from 'lucide-react';
import { api } from './api';
import InspectorPanel from './components/InspectorPanel';
import AddRecordModal from './components/AddRecordModal';
import PrescriptionUploadModal from './components/PrescriptionUploadModal';
import DoctorDashboard from './components/DoctorDashboard';

const SAMPLE_PROMPTS = [
  'What medicines and dosages are in my uploaded prescription?',
  'What dietary precautions and follow-up instructions did my doctor give?',
  'What symptoms did I mention in my last meeting, and what are my allergies?',
  'Check my diagnostic test reports and doctor notes',
  'Find nearby TB specialists',
];

export default function App() {
  const [activeView, setActiveView] = useState('patient');
  const [health, setHealth] = useState(null);
  const [patients, setPatients] = useState([]);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [records, setRecords] = useState(null);
  const [directory, setDirectory] = useState(null);
  const [language, setLanguage] = useState('en');
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        'Hello! I am the **Swasthya Setu Health RAG Assistant**. Upload a handwritten prescription or select a patient on the left to ask about medicines, dosages, precautions, diagnostic reports, or follow-up plans.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastTrace, setLastTrace] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showRxModal, setShowRxModal] = useState(false);
  const [coords, setCoords] = useState({ lat: 28.5672, lng: 77.21 });
  const endRef = useRef(null);

  const loadBootstrap = async () => {
    try {
      const [h, pts, dir] = await Promise.all([
        api.getHealth(),
        api.listPatients(),
        api.getDirectory(coords.lat, coords.lng),
      ]);
      setHealth(h);
      setPatients(pts);
      setDirectory(dir);
      if (pts.length > 0 && !selectedPatientId) {
        setSelectedPatientId(pts[0].id);
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Backend connection pending (${err.message}). Start the backend server on port 8000 to interact.`,
        },
      ]);
    }
  };

  useEffect(() => {
    loadBootstrap();
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        () => {}
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshPatientRecords = async (pid) => {
    if (!pid) return;
    try {
      const data = await api.getPatientRecords(pid);
      setRecords(data);
    } catch {
      setRecords(null);
    }
  };

  useEffect(() => {
    refreshPatientRecords(selectedPatientId);
  }, [selectedPatientId]);

  useEffect(() => {
    api.getDirectory(coords.lat, coords.lng).then(setDirectory).catch(() => {});
  }, [coords.lat, coords.lng]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  const sendMessage = async (textToSend) => {
    const query = (textToSend ?? input).trim();
    if (!query || !selectedPatientId || loading) return;

    setMessages((prev) => [...prev, { role: 'user', content: query }]);
    if (!textToSend) setInput('');
    setLoading(true);

    try {
      const res = await api.queryChatbot({
        patient_id: selectedPatientId,
        message: query,
        language,
        latitude: coords.lat,
        longitude: coords.lng,
      });
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          trace: res,
        },
      ]);
      setLastTrace(res);
      refreshPatientRecords(selectedPatientId);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: `Error querying assistant: ${err.message}` },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handlePatientSwitch = (pid) => {
    setSelectedPatientId(pid);
    setLastTrace(null);
    const chosen = patients.find((p) => p.id === pid);
    setMessages([
      {
        role: 'assistant',
        content: `Switched context to **${chosen?.full_name || pid}**. All RAG searches and tool calls are strictly scoped to this patient.`,
      },
    ]);
  };

  const activePatient = patients.find((p) => p.id === selectedPatientId);

  return (
    <div className="min-h-screen lg:h-screen w-full flex flex-col bg-slate-100 lg:overflow-hidden">
      {/* Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-blue-600 to-teal-500 text-white flex items-center justify-center shadow-xs">
            <Stethoscope className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-sm font-bold text-slate-900 leading-tight">
              Swasthya Setu — Health RAG Assistant
            </h1>
            <p className="text-[11px] text-slate-500">
              Patient-Scoped Hybrid RAG + Agentic Tool Calling
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-xl border border-slate-200">
          <button
            type="button"
            onClick={() => setActiveView('patient')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              activeView === 'patient'
                ? 'bg-white text-blue-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <MessageSquareHeart className="w-3.5 h-3.5" />
            Patient RAG Assistant
          </button>
          <button
            type="button"
            onClick={() => setActiveView('doctor')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              activeView === 'doctor'
                ? 'bg-white text-blue-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5" />
            Doctor Visit Summary
          </button>
        </div>

        <div className="hidden md:flex items-center gap-2 text-xs">
          {health ? (
            <>
              <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                LLM: {health.llm_mode}
              </span>
              <span className="px-2.5 py-1 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium">
                RAG: {health.vector_mode} ({health.indexed_chunks} chunks)
              </span>
            </>
          ) : (
            <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-medium">
              Backend Offline
            </span>
          )}
        </div>
      </header>

      {activeView === 'doctor' ? (
        <DoctorDashboard patients={patients} />
      ) : (
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[270px_1fr_400px] min-h-0">
        {/* Left Sidebar */}
        <aside className="bg-white border-r border-slate-200 p-4 flex flex-col gap-4 overflow-y-auto">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Active Patient Scope
            </label>
            <div className="space-y-1.5">
              {patients.map((p) => (
                <button
                  key={p.id}
                  onClick={() => handlePatientSwitch(p.id)}
                  className={`w-full text-left p-2.5 rounded-xl border transition-all text-xs ${
                    selectedPatientId === p.id
                      ? 'bg-blue-50 border-blue-500 text-blue-900 shadow-xs'
                      : 'bg-white border-slate-200 hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">{p.full_name}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                      {p.blood_group}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                    {p.chronic_conditions || 'No chronic conditions'}
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-1.5">
              Response Language
            </label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full border border-slate-300 rounded-lg px-2.5 py-2 text-xs bg-white"
            >
              <option value="en">English (en)</option>
              <option value="hi">Hindi (hi)</option>
              <option value="ta">Tamil (ta)</option>
              <option value="te">Telugu (te)</option>
              <option value="bn">Bengali (bn)</option>
              <option value="mr">Marathi (mr)</option>
            </select>
          </div>

          <div className="space-y-2">
            <button
              onClick={() => setShowRxModal(true)}
              disabled={!selectedPatientId}
              className="w-full py-2.5 px-3 rounded-xl bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors shadow-xs"
            >
              <Upload className="w-3.5 h-3.5" />
              Upload Prescription
            </button>
            <button
              onClick={() => setShowAddModal(true)}
              disabled={!selectedPatientId}
              className="w-full py-2 px-3 rounded-xl bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 flex items-center justify-center gap-1.5 disabled:opacity-50 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Add &amp; Index Record
            </button>
          </div>

          <div className="mt-auto space-y-2 text-[11px] text-slate-500 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <div className="flex items-center gap-1.5 font-medium text-slate-700">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Patient Isolation Enforced
            </div>
            <p>Queries are strictly filtered by patient_id metadata in SQLite &amp; Pinecone.</p>
            <div className="flex items-center gap-1 text-slate-600 pt-1">
              <MapPin className="w-3 h-3" />
              GPS: {coords.lat.toFixed(2)}, {coords.lng.toFixed(2)}
            </div>
          </div>
        </aside>

        {/* Center Chat Area */}
        <main className="flex flex-col min-h-[500px] lg:min-h-0 bg-slate-50">
          {activePatient && (
            <div className="bg-white/90 border-b border-slate-200 px-5 py-2.5 flex items-center justify-between gap-4 text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-semibold text-slate-800 truncate">{activePatient.full_name}</span>
                <span className="text-slate-400">|</span>
                <span className="text-slate-600 truncate">ABHA: {activePatient.abha_id}</span>
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 font-medium">
                  <AlertCircle className="w-3 h-3" />
                  Allergies: {activePatient.known_allergies}
                </span>
              </div>
              <button
                type="button"
                onClick={() => handlePatientSwitch(selectedPatientId)}
                className="text-slate-500 hover:text-slate-800 flex items-center gap-1 shrink-0"
                title="Clear conversation"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Reset
              </button>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`flex max-w-[85%] gap-2.5 ${
                    m.role === 'user' ? 'flex-row-reverse' : 'flex-row'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      m.role === 'user'
                        ? 'bg-blue-600 text-white'
                        : 'bg-white border border-slate-200 text-blue-600'
                    }`}
                  >
                    {m.role === 'user' ? <User className="w-4 h-4" /> : <Bot className="w-4 h-4" />}
                  </div>
                  <div className="space-y-1.5">
                    <div
                      className={`rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-xs space-y-2 ${
                        m.role === 'user'
                          ? 'bg-blue-600 text-white rounded-tr-xs'
                          : 'bg-white border border-slate-200 text-slate-800 rounded-tl-xs'
                      }`}
                    >
                      <ReactMarkdown>{m.content}</ReactMarkdown>
                    </div>
                    {m.trace && (
                      <div className="flex flex-wrap items-center gap-1.5 pl-1">
                        {m.trace.tool_calls?.map((tc, i) => (
                          <button
                            key={i}
                            type="button"
                            onClick={() => setLastTrace(m.trace)}
                            className="inline-flex items-center gap-1 text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100"
                          >
                            <Wrench className="w-2.5 h-2.5" />
                            {tc.tool}()
                          </button>
                        ))}
                        {m.trace.retrieved_sources?.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setLastTrace(m.trace)}
                            className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                          >
                            <FileSearch className="w-2.5 h-2.5" />
                            {m.trace.retrieved_sources.length} RAG sources
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}

            {loading && (
              <div className="flex items-center gap-2 text-xs text-slate-500 pl-10">
                <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                Running tools &amp; querying patient RAG index...
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* Sample Prompts + Input */}
          <div className="bg-white border-t border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => sendMessage(prompt)}
                  className="text-[11px] px-2.5 py-1 rounded-full bg-slate-100 hover:bg-blue-50 hover:text-blue-700 text-slate-600 border border-slate-200 transition-colors flex items-center gap-1"
                >
                  <Sparkles className="w-3 h-3 text-blue-500" />
                  {prompt}
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask about symptoms, test results, allergies, transcripts, or nearby doctors..."
                className="flex-1 bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="submit"
                disabled={!input.trim() || loading}
                className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white rounded-xl font-medium text-sm flex items-center gap-1.5 transition-colors"
              >
                <Send className="w-4 h-4" />
                Send
              </button>
            </form>
          </div>
        </main>

        {/* Right RAG & Tool Inspector */}
        <InspectorPanel
          patientId={selectedPatientId}
          records={records}
          lastTrace={lastTrace}
          directory={directory}
        />
      </div>
      )}

      {showRxModal && (
        <PrescriptionUploadModal
          patientId={selectedPatientId}
          patientName={activePatient?.full_name || selectedPatientId}
          llmMode={health?.llm_mode}
          onClose={() => setShowRxModal(false)}
          onUploaded={(saved) => {
            refreshPatientRecords(selectedPatientId);
            loadBootstrap();
            setMessages((prev) => [
              ...prev,
              {
                role: 'assistant',
                content: `Uploaded & indexed prescription **${saved.file_name || saved.id}** (${saved.doctor_name}, ${saved.visit_date}) with **${saved.medicines?.length || 0} medicines** and **${saved.precautions?.length || 0} precautions**. Ask me anything about your dosages, precautions, or follow-up plan!`,
              },
            ]);
          }}
        />
      )}

      {showAddModal && (
        <AddRecordModal
          patientId={selectedPatientId}
          onClose={() => setShowAddModal(false)}
          onAdded={() => {
            refreshPatientRecords(selectedPatientId);
            loadBootstrap();
          }}
        />
      )}
    </div>
  );
}
