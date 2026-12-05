#!/usr/bin/env node
// Local sink for Elsewear dev telemetry. Only builds made with ELSEWEAR_DEV_TELEMETRY=1 post here.
// Appends each scrubbed event to .debug/events.ndjson (override with ELSEWEAR_TELEMETRY_FILE, port with ELSEWEAR_TELEMETRY_PORT).
import { createServer } from 'node:http';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOST = '127.0.0.1';
const PORT = Number(process.env.ELSEWEAR_TELEMETRY_PORT || 4789);
const MAX_BODY_BYTES = 16 * 1024;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = resolve(process.env.ELSEWEAR_TELEMETRY_FILE || resolve(repoRoot, '.debug/events.ndjson'));

mkdirSync(dirname(outFile), { recursive: true });

const FORBIDDEN_KEYS = /^(?:api[_-]?key|authorization|token|secret|password|cookie)$/i;

function scrub(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const clean = {};
  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.test(key)) continue;
    if (typeof entry === 'string') {
      clean[key] = entry.replace(/sk-or-[^\s"']+|Bearer\s+\S+|Key\s+\S+|data:image\/[^\s"']+/gi, '[REDACTED]').slice(0, 300);
    } else if (typeof entry === 'number' || typeof entry === 'boolean' || entry === null) {
      clean[key] = entry;
    }
  }
  return clean;
}

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, file: outFile }));
    return;
  }
  if (req.method !== 'POST' || req.url !== '/events') {
    res.writeHead(404);
    res.end();
    return;
  }
  const chunks = [];
  let size = 0;
  req.on('data', chunk => {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      res.writeHead(413);
      res.end();
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    if (res.writableEnded) return;
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const clean = scrub(parsed);
      if (!clean) {
        res.writeHead(400);
        res.end();
        return;
      }
      if (!clean.ts) clean.ts = new Date().toISOString();
      appendFileSync(outFile, `${JSON.stringify(clean)}\n`, 'utf8');
      res.writeHead(204);
      res.end();
    } catch {
      res.writeHead(400);
      res.end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Elsewear telemetry collector listening on http://${HOST}:${PORT}/events -> ${outFile}`);
});
