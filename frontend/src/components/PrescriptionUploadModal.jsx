import React, { useState } from 'react';
import { X, Upload, FileImage, Sparkles, CheckCircle2 } from 'lucide-react';
import { api } from '../api';

const SAMPLE_HANDWRITTEN_RX_TEXT = `Rx - Dr. Rajeshwar Singh (Fortis Orthopedics)
Date: 2026-12-16
Medicines:
1. Tab Aceclofenac 100mg - 1 tablet twice daily after meals for 7 days
2. Cap Pantoprazole 40mg - 1 capsule every morning before breakfast for 7 days
3. Calcium + Vitamin D3 500mg - 1 tablet once daily after dinner for 30 days
Precautions & Diet:
- Immobilize right wrist with crepe/splint for 2 weeks; avoid lifting heavy objects.
- Drink 2.5L water daily and avoid taking Aceclofenac on an empty stomach.
Follow-up: Return after 15 days for repeat wrist X-ray and mobility assessment.`;

function createSamplePrescriptionPngDataUrl() {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 420;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fffdf7';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Subtle prescription pad border & header
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.strokeRect(12, 12, canvas.width - 24, canvas.height - 24);
  ctx.fillStyle = '#1e3a8a';
  ctx.font = 'bold 20px Georgia, serif';
  ctx.fillText('SWASTHYA CLINIC — OPD PRESCRIPTION', 32, 48);
  ctx.font = '14px Georgia, serif';
  ctx.fillStyle = '#475569';
  ctx.fillText('Dr. Rajeshwar Singh | Date: 2026-12-16', 32, 72);

  ctx.strokeStyle = '#94a3b8';
  ctx.beginPath();
  ctx.moveTo(32, 84);
  ctx.lineTo(608, 84);
  ctx.stroke();

  // Handwritten-style lines
  ctx.fillStyle = '#1e293b';
  ctx.font = 'italic 17px "Segoe Script", "Comic Sans MS", cursive';
  const lines = [
    'Rx:',
    '1. Tab Aceclofenac 100mg — 1 tab BD after meals x 7 days',
    '2. Cap Pantoprazole 40mg — 1 cap OD before breakfast x 7d',
    '3. Tab Calcium + Vit D3 500mg — 1 tab HS after dinner x 30d',
    '',
    'Precautions & Diet:',
    '- Wrist splint for 2 weeks; avoid lifting heavy objects',
    '- Drink 2.5L water daily; never take painkiller empty stomach',
    '',
    'Follow-up: Review after 15 days with repeat wrist X-ray.',
  ];
  lines.forEach((line, i) => {
    ctx.fillText(line, 36, 120 + i * 27);
  });
  return canvas.toDataURL('image/png');
}

export default function PrescriptionUploadModal({ patientId, patientName, llmMode, onClose, onUploaded }) {
  const [fileName, setFileName] = useState('');
  const [mimeType, setMimeType] = useState('text/plain');
  const [fileBase64, setFileBase64] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [visitDate, setVisitDate] = useState(new Date().toISOString().slice(0, 10));
  const [rawText, setRawText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    setFileName(file.name);
    setMimeType(file.type || 'application/octet-stream');

    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const base64 = result.includes(',') ? result.split(',')[1] : '';
      setFileBase64(base64);
      if (file.type.startsWith('image/')) {
        setPreviewUrl(result);
      } else {
        setPreviewUrl('');
        if (file.type.startsWith('text/') || /\.(txt|md|csv|json)$/i.test(file.name)) {
          try {
            setRawText(atob(base64));
          } catch {
            // Keep existing text
          }
        }
      }
    };
    reader.readAsDataURL(file);
  };

  const handleLoadSampleRx = () => {
    setError('');
    const dataUrl = createSamplePrescriptionPngDataUrl();
    setPreviewUrl(dataUrl);
    setFileBase64(dataUrl.split(',')[1]);
    setFileName('sample_handwritten_rx.png');
    setMimeType('image/png');
    setDoctorName('Dr. Rajeshwar Singh');
    setVisitDate('2026-12-16');
    setRawText(SAMPLE_HANDWRITTEN_RX_TEXT);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const saved = await api.uploadPrescription(patientId, {
        file_name: fileName || 'prescription_note.txt',
        mime_type: mimeType || 'text/plain',
        file_base64: fileBase64,
        raw_text: rawText,
        doctor_name: doctorName,
        visit_date: visitDate,
      });
      onUploaded(saved);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const isCloudVision = llmMode === 'gemini_cloud';

  return (
    <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-xl border border-slate-200 overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 bg-slate-50">
          <div>
            <h3 className="font-semibold text-slate-800 flex items-center gap-2 text-sm">
              <Upload className="w-4 h-4 text-blue-600" />
              Upload Prescription for {patientName}
            </h3>
            <p className="text-[11px] text-slate-500">
              {isCloudVision
                ? 'Gemini Vision OCR active — upload a handwritten image or document.'
                : 'Upload a prescription document (.txt/.md) or image + prescription text for RAG indexing.'}
            </p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 text-xs overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-blue-50/70 border border-blue-200 rounded-xl p-3">
            <div className="text-blue-900">
              <div className="font-semibold">Quick Interview Demo</div>
              <div className="text-[11px] text-blue-700">
                Generate a handwritten prescription image and extract medicines, precautions &amp; follow-up.
              </div>
            </div>
            <button
              type="button"
              onClick={handleLoadSampleRx}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium flex items-center gap-1.5 shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Load Sample Rx Image
            </button>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Prescription Image or Document (PNG, JPG, PDF, TXT, MD)
            </label>
            <label className="flex items-center justify-center gap-2 border-2 border-dashed border-slate-300 hover:border-blue-400 rounded-xl p-4 cursor-pointer bg-slate-50 transition-colors">
              <FileImage className="w-4 h-4 text-slate-500" />
              <span className="text-slate-600">
                {fileName ? `Selected: ${fileName}` : 'Choose prescription photo or document...'}
              </span>
              <input
                type="file"
                accept="image/*,.txt,.md,.pdf,.json"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>

          {previewUrl && (
            <div className="border border-slate-200 rounded-xl p-2 bg-slate-50">
              <img
                src={previewUrl}
                alt="Prescription preview"
                className="max-h-44 mx-auto rounded-lg object-contain"
              />
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Doctor Name</label>
              <input
                type="text"
                value={doctorName}
                onChange={(e) => setDoctorName(e.target.value)}
                placeholder="e.g. Dr. Rajeshwar Singh"
                className="w-full border border-slate-300 rounded-lg px-2.5 py-2"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">Visit Date</label>
              <input
                type="date"
                value={visitDate}
                onChange={(e) => setVisitDate(e.target.value)}
                className="w-full border border-slate-300 rounded-lg px-2.5 py-2"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-700 mb-1">
              Prescription Text / Transcribed Notes {isCloudVision ? '(optional with image)' : '(auto-filled for .txt or review for images)'}
            </label>
            <textarea
              rows={5}
              value={rawText}
              onChange={(e) => setRawText(e.target.value)}
              placeholder="Medicines, dosage instructions, dietary/lifestyle precautions, and follow-up date..."
              className="w-full border border-slate-300 rounded-lg p-2.5 font-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          {error && <p className="text-rose-600 font-medium">{error}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || (!fileBase64 && !rawText.trim())}
              className="px-4 py-2 font-semibold bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              {submitting ? 'Extracting & Indexing...' : 'Save & Index Prescription'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
