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
} from 'lucide-react';
import { api } from './api';
import InspectorPanel from './components/InspectorPanel';
import AddRecordModal from './components/AddRecordModal';

const SAMPLE_PROMPTS = [
  'What symptoms did I mention in my last meeting, and what are my allergies?',
  'Check my diagnostic test reports and doctor notes',
  'Find nearby TB specialists',
  'Check my active referrals and upcoming appointments',
  'Book a diagnostic appointment at a nearby center',
];

export default function App() {
  const [health, setHealth] = useState(null);
  const [patients, setPatients] = useState([]);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [records, setRecords] = useState(null);
  const [language, setLanguage] = useState('en');
  const [messages, setMessages] = useState([
    {
      role: 'assistant',
      content:
        'Hello! I am the **Swasthya Setu Health RAG Assistant**. Select a patient on the left and ask about diagnostic reports, consultation transcripts, allergies, referrals, or nearby doctors.',
    },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [lastTrace, setLastTrace] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [coords, setCoords] = useState({ lat: 28.5672, lng: 77.21 });
  const endRef = useRef(null);

  const loadBootstrap = async () => {
    try {
      const [h, pts] = await Promise.all([api.getHealth(), api.listPatients()]);
      setHealth(h);
      setPatients(pts);
      if (pts.length > 0 && !selectedPatientId) {
        setSelectedPatientId(pts[0].id);
      }
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: `Backend connection pending (${err.message}). Start FastAPI on port 8000 to interact.`,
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
      setMessages((prev) => [...prev, { role: 'assistant', content: res.reply }]);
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

  return (
    <div className="h-screen w-screen flex flex-col bg-slate-100 overflow-hidden">
      {/* Top Bar */}
      <header className="h-14 bg-white border-b border-slate-200 px-5 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
            <Stethoscope className="w-4 h-4" />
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

        <div className="flex items-center gap-2 text-xs">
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

      {/* Main 3-column Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[270px_1fr_380px] min-h-0">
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
                  <div className="font-semibold">{p.full_name}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {p.blood_group} • {p.chronic_conditions || 'No chronic conditions'}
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

          <button
            onClick={() => setShowAddModal(true)}
            disabled={!selectedPatientId}
            className="w-full py-2 px-3 rounded-xl bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            Add &amp; Index Record
          </button>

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
        <main className="flex flex-col min-h-0 bg-slate-50">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {messages.map((m, idx) => (
              <div
                key={idx}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`flex max-w-[82%] gap-2.5 ${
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
                  <div
                    className={`rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-xs ${
                      m.role === 'user'
                        ? 'bg-blue-600 text-white rounded-tr-xs'
                        : 'bg-white border border-slate-200 text-slate-800 rounded-tl-xs'
                    }`}
                  >
                    <ReactMarkdown>{m.content}</ReactMarkdown>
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
        <InspectorPanel patientId={selectedPatientId} records={records} lastTrace={lastTrace} />
      </div>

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
