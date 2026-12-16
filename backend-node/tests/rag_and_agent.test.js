import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../src/server.js';

async function withServer(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swasthya-rag-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const server = createAppServer({ dbPath });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test('health endpoint and seeded patients', async () => {
  await withServer(async (baseUrl) => {
    const hRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(hRes.status, 200);
    const health = await hRes.json();
    assert.equal(health.status, 'ok');
    assert.ok(health.patients >= 3);
    assert.ok(health.indexed_chunks > 0);

    const pRes = await fetch(`${baseUrl}/api/patients`);
    assert.equal(pRes.status, 200);
    const patients = await pRes.json();
    assert.ok(patients.length >= 3);
  });
});

test('RAG strictly isolates patient records', async () => {
  await withServer(async (baseUrl) => {
    const aaravRes = await fetch(`${baseUrl}/api/rag/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-aarav-001',
        query: 'Penicillin allergy sputum CBNAAT',
        top_k: 3,
      }),
    });
    assert.equal(aaravRes.status, 200);
    const aaravHits = (await aaravRes.json()).results;
    assert.ok(aaravHits.some((h) => h.content.includes('Penicillin') || h.content.includes('CBNAAT')));

    const rohanRes = await fetch(`${baseUrl}/api/rag/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-rohan-003',
        query: 'Penicillin allergy sputum CBNAAT',
        top_k: 3,
      }),
    });
    assert.equal(rohanRes.status, 200);
    const rohanHits = (await rohanRes.json()).results;
    assert.ok(!rohanHits.some((h) => h.content.includes('CBNAAT')));
  });
});

test('ingesting transcript auto-indexes and answers via chatbot', async () => {
  await withServer(async (baseUrl) => {
    const addRes = await fetch(`${baseUrl}/api/patients/pat-rohan-003/transcripts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        consultation_date: '2026-12-17',
        transcript_text: 'Patient reports persistent wrist stiffness; advised physiotherapy twice weekly.',
      }),
    });
    assert.equal(addRes.status, 200);
    const addJson = await addRes.json();
    assert.ok(addJson.indexed_chunks > 0);

    const chatRes = await fetch(`${baseUrl}/api/chatbot/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-rohan-003',
        message: 'What did my consultation transcript say about wrist stiffness?',
      }),
    });
    assert.equal(chatRes.status, 200);
    const chat = await chatRes.json();
    assert.match(chat.reply.toLowerCase(), /physiotherapy|stiffness/);
    assert.ok(chat.tool_calls.length >= 1);
    assert.ok(chat.retrieved_sources.length >= 1);
  });
});

test('nearby doctors and diagnostic appointment booking', async () => {
  await withServer(async (baseUrl) => {
    const docRes = await fetch(`${baseUrl}/api/chatbot/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-aarav-001',
        message: 'Find nearby TB specialists',
        latitude: 28.5672,
        longitude: 77.21,
      }),
    });
    assert.equal(docRes.status, 200);
    const docJson = await docRes.json();
    assert.ok(docJson.reply.includes('Ananya Mehta'));

    const bookRes = await fetch(`${baseUrl}/api/chatbot/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-priya-002',
        message: 'Book a diagnostic appointment at a nearby center',
        latitude: 19.0022,
        longitude: 72.8416,
      }),
    });
    assert.equal(bookRes.status, 200);
    const bookJson = await bookRes.json();
    assert.ok(bookJson.reply.includes('Booked an in-person diagnostic appointment'));
  });
});

test('prescription upload extracts medicines/precautions and powers RAG Q&A', async () => {
  await withServer(async (baseUrl) => {
    const rxText = [
      'Rx - Dr. Rajeshwar Singh',
      'Date: 2026-12-16',
      'Medicines:',
      '1. Tab Aceclofenac 100mg - 1 tablet twice daily after meals for 7 days',
      '2. Cap Pantoprazole 40mg - 1 capsule before breakfast for 7 days',
      'Precautions & Diet:',
      '- Immobilize right wrist with splint for 2 weeks; avoid lifting heavy objects.',
      'Follow-up: Return after 15 days for repeat wrist X-ray.',
    ].join('\n');

    const uploadRes = await fetch(`${baseUrl}/api/patients/pat-rohan-003/prescriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        file_name: 'wrist_rx.txt',
        mime_type: 'text/plain',
        file_base64: Buffer.from(rxText, 'utf8').toString('base64'),
      }),
    });
    assert.equal(uploadRes.status, 200);
    const uploaded = await uploadRes.json();
    assert.equal(uploaded.medicines.length, 2);
    assert.ok(uploaded.precautions.some((p) => p.includes('splint')));

    const askRes = await fetch(`${baseUrl}/api/chatbot/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patient_id: 'pat-rohan-003',
        message: 'What medicines and precautions were prescribed in my uploaded prescription?',
      }),
    });
    assert.equal(askRes.status, 200);
    const askJson = await askRes.json();
    assert.ok(askJson.reply.includes('Aceclofenac'));
    assert.ok(askJson.reply.includes('15 days'));
  });
});

test('doctor patient ID lookup generates automated visit summary', async () => {
  await withServer(async (baseUrl) => {
    const sumRes = await fetch(`${baseUrl}/api/doctor/patient-summary?q=pat-aarav-001`);
    assert.equal(sumRes.status, 200);
    const summary = await sumRes.json();
    assert.equal(summary.patient.id, 'pat-aarav-001');
    assert.ok(summary.executive_summary.includes('Penicillin'));
    assert.ok(summary.previous_visit_issues.some((s) => s.toLowerCase().includes('cough')));
    assert.ok(summary.prescribed_medicines.length >= 1);
    assert.ok(summary.follow_up_instructions.length >= 1);
  });
});
