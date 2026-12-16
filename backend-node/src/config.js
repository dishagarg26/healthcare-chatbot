import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const BASE_DIR = path.resolve(__dirname, '..');

function loadDotEnv(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const val = trimmed.slice(idx + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadDotEnv(path.join(BASE_DIR, '.env'));

export function getSettings() {
  return {
    port: Number(process.env.PORT || 8000),
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    pineconeApiKey: (process.env.PINECONE_API_KEY || '').trim(),
    pineconeIndexName: (process.env.PINECONE_INDEX_NAME || 'swasthya-setu-rag').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim(),
    geminiEmbeddingModel: (process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001').trim(),
    sarvamApiKey: (process.env.SARVAM_API_KEY || '').trim(),
    databasePath: process.env.DATABASE_PATH || path.join(BASE_DIR, 'data', 'health_rag.db'),
  };
}
