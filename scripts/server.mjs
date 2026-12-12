// The server.
//
// Projects 1 to 4 did not need one. The bot ran on a timer and the website
// only showed what was already saved. Now somebody types into a box and
// wants an answer straight away, so something has to be awake and waiting.
// That is this file.
//
// It does two jobs:
//   1. hands the browser the web page
//   2. when the page sends in a submission, asks the panel of judges and
//      sends back their scores and the verdict
//
// The secret key stays here, on the computer running this file. The browser
// only ever sees the page and the scores.
//
// Run it:  node --env-file=.env scripts/server.mjs
// Then open http://localhost:3000

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getGeminiApiKey } from './ai.mjs';
import { explainSplit } from './judge.mjs';
import { runPanel } from './panel.mjs';

const PORT = Number(process.env.PORT || 3000);
const HOST = '0.0.0.0';
const ROOT = resolve(import.meta.dirname, '..');

// The only files the browser is allowed to have. Anything not on this list,
// including the .env file with the key in it, is never sent out.
const PUBLIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/config.json': { file: 'config.json', type: 'application/json; charset=utf-8' },
  '/demo.json': { file: 'docs/demo.json', type: 'application/json; charset=utf-8' },
};

// Nobody needs to send more than this. It stops someone from pasting a whole
// book in and keeping the server busy.
const MAX_BODY_BYTES = 20000;

function send(res, status, type, body, method = 'GET') {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(method === 'HEAD' ? undefined : body);
}

function sendJSON(res, status, data) {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(data));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) throw new Error('That is far too much to send in one go.');
  }
  return body;
}

// The config is read fresh every time, so a learner who changes config.json
// sees the change on the next button press without restarting anything.
async function loadConfig() {
  return JSON.parse(await readFile(resolve(ROOT, 'config.json'), 'utf8'));
}

async function findRecordedSample(text) {
  try {
    const demo = JSON.parse(await readFile(resolve(ROOT, 'docs/demo.json'), 'utf8'));
    for (const topic of demo.topics || []) {
      const hit = (topic.samples || []).find((s) => s.submission.trim() === text);
      if (hit) {
        const split = explainSplit(hit.response.results);
        return {
          ...hit.response,
          verdict: split ? { ...hit.response.verdict, split } : hit.response.verdict,
          recorded: demo.recorded,
        };
      }
    }
  } catch {
    // Ignore missing/unreadable demo.json and fall back to normal panel execution.
  }
  return null;
}

const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;

  if (req.method === 'POST' && path === '/api/judge') {
    try {
      const { submission } = JSON.parse(await readBody(req));
      const text = String(submission || '').trim();
      if (!text) return sendJSON(res, 400, { error: 'Type something in the box first.' });
      if (!getGeminiApiKey()) {
        const recorded = await findRecordedSample(text);
        if (recorded) return sendJSON(res, 200, recorded);
      }
      const result = await runPanel(await loadConfig(), text);
      return sendJSON(res, 200, result);
    } catch (err) {
      // The full detail goes in the terminal for whoever is running the
      // server. The page gets a plain sentence.
      console.error(err);
      return sendJSON(res, 500, { error: err.message });
    }
  }

  const page = PUBLIC_FILES[path];
  if ((req.method === 'GET' || req.method === 'HEAD') && page) {
    return send(res, 200, page.type, await readFile(resolve(ROOT, page.file)), req.method);
  }

  // The judges' pictures. Only pictures, and only from the avatars folder:
  // the name may only use letters, numbers and dashes, so nobody can ask
  // for ../.env or any other file by sneaking a path into the name.
  const picture = path.match(/^\/avatars\/([a-z0-9-]+)\.(svg|png)$/);
  if ((req.method === 'GET' || req.method === 'HEAD') && picture) {
    const type = picture[2] === 'svg' ? 'image/svg+xml' : 'image/png';
    try {
      return send(res, 200, type, await readFile(resolve(ROOT, `avatars/${picture[1]}.${picture[2]}`)), req.method);
    } catch {
      // No such picture. Fall through to Not found.
    }
  }

  send(res, 404, 'text/plain; charset=utf-8', 'Not found', req.method);
});

server.listen(PORT, HOST, () => {
  console.log(`The judges are ready at http://${HOST}:${PORT}`);
  if (!getGeminiApiKey()) {
    console.log('Warning: no GEMINI_API_KEY_2 or GEMINI_API_KEY found. The page will load, and recorded demo examples work, but live judging needs a key.');
  }
});
