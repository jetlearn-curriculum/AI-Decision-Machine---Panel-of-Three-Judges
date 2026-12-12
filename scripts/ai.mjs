// THE ONLY FILE THAT TALKS TO THE AI.
//
// This is the only file that changes if the AI provider or the hosting
// changes. Everything else in the project asks this file for an answer and
// never calls an AI itself.

import { GoogleGenAI, Type } from '@google/genai';

function resolveModel(raw) {
  const cleaned = String(raw || '').replace(/^models\//, '').trim();
  if (!cleaned) return 'gemini-4-hydrogen';
  if (/^[a-z0-9][a-z0-9.-]*$/i.test(cleaned)) return cleaned.toLowerCase();
  if (/flash[\s-]*lite/i.test(cleaned)) return 'gemini-3.5-flash-lite';
  return 'gemini-4-hydrogen';
}

const MODEL = resolveModel(process.env.AI_MODEL);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const JUDGE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    status: {
      type: Type.STRING,
      enum: ['scored', 'refused', 'needs_more'],
      description: 'Use "scored" when grading the opinion, "refused" when a rule stops you from scoring, or "needs_more" when they need to provide more detail.',
    },
    score: {
      type: Type.INTEGER,
      description: 'Whole number from 1 to 10 when status is "scored", or 0 when status is "refused" or "needs_more".',
    },
    reason: {
      type: Type.STRING,
      description: 'In-character explanation: two sentences if scored, or one friendly sentence if refused or asking for more detail.',
    },
  },
  required: ['status', 'reason'],
};

export function getGeminiApiKey() {
  return (
    process.env.GEMINI_API_KEY_2
    || process.env.GEMINI_API_KEY2
    || process.env.GEMINI_API_KEY
    || ''
  ).trim();
}

function isRetryable(err) {
  const status = err?.status ?? err?.code;
  if (status === 429 || status === 500 || status === 503) return true;
  const msg = String(err?.message || '');
  return /\b(429|500|503|RESOURCE_EXHAUSTED|UNAVAILABLE)\b/i.test(msg);
}

// Asks once. Returns the answer, or says the AI was too busy to answer.
async function askOnce(prompt, ai, options = {}) {
  try {
    const request = {
      model: MODEL,
      contents: prompt,
    };
    if (options.json) {
      request.config = {
        responseMimeType: 'application/json',
        responseSchema: options.responseSchema || JUDGE_RESPONSE_SCHEMA,
      };
    }
    const response = await ai.models.generateContent(request);
    const text = (response.text || '').trim();
    if (!text) throw new Error('The AI sent back an empty answer.');
    return { text };
  } catch (err) {
    if (isRetryable(err)) {
      console.error(`The AI was busy: ${String(err.message || err).slice(0, 300)}`);
      return { busy: true };
    }
    throw err;
  }
}

export async function askAI(prompt, options = {}) {
  const key = getGeminiApiKey();
  if (!key) {
    throw new Error('The GEMINI_API_KEY_2 / GEMINI_API_KEY secret is missing, so the judges cannot think. See the README.');
  }

  const ai = new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  // A busy AI often frees up a moment later, so try three times, waiting
  // a little longer each time, before giving up.
  const waits = [0, 3000, 8000];
  for (const wait of waits) {
    if (wait) await sleep(wait);
    const answer = await askOnce(prompt, ai, options);
    if (!answer.busy) return answer.text;
  }

  const err = new Error('The AI is very busy right now. Wait a minute, then try again.');
  err.busy = true; // lets other code tell "busy" apart from "broken"
  throw err;
}
