// Runs the real @google/genai SDK against a local mock of the Gemini REST API,
// so the request we send and the response parsing are tested without an API key.
import assert from 'node:assert/strict';
import type { ServerResponse } from 'node:http';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ApiError } from '@google/genai';
import { configuredModels, generateText } from '../services/llmService';
import {
  sendJson,
  startServer,
  type RecordedRequest,
  type TestServer,
} from './httpServer';

const geminiResponse = (text: string) => ({
  candidates: [
    {
      content: { role: 'model', parts: [{ text }] },
      finishReason: 'STOP',
      index: 0,
    },
  ],
  usageMetadata: {
    promptTokenCount: 812,
    candidatesTokenCount: 95,
    thoughtsTokenCount: 40,
    totalTokenCount: 947,
  },
});

const geminiError = (code: number, status: string) => ({
  error: { code, message: `mock ${status}`, status },
});

describe('generateText (Gemini SDK against a local mock)', () => {
  let server: TestServer;
  let respond: (request: RecordedRequest, response: ServerResponse) => void;
  const request = { systemInstruction: 'SYSTEM RULES', prompt: 'USER PROMPT' };

  before(async () => {
    server = await startServer((req, res) => respond(req, res));
  });

  beforeEach(() => {
    server.requests.length = 0;
    process.env.GEMINI_BASE_URL = server.url;
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.GEMINI_MODEL;
    delete process.env.GEMINI_FALLBACK_MODEL;
  });

  after(async () => {
    for (const key of ['GEMINI_BASE_URL', 'GEMINI_API_KEY', 'GEMINI_FALLBACK_MODEL']) {
      delete process.env[key];
    }
    await server.close();
  });

  it('sends the system instruction and prompt, and returns text and usage', async () => {
    respond = (_req, res) => sendJson(res, 200, geminiResponse('## Report'));

    const result = await generateText(request);

    assert.deepEqual(result, {
      text: '## Report',
      model: 'gemini-3.5-flash-lite',
      usage: { inputTokens: 812, outputTokens: 95, thinkingTokens: 40 },
    });
    assert.equal(server.requests.length, 1);
    const sent = server.requests[0];
    assert.equal(sent.method, 'POST');
    assert.match(sent.url, /\/models\/gemini-3\.5-flash-lite:generateContent(\?|$)/);
    assert.equal(sent.headers['x-goog-api-key'], 'test-key');
    const body = JSON.parse(sent.body);
    assert.equal(body.contents[0].parts[0].text, 'USER PROMPT');
    assert.equal(body.systemInstruction.parts[0].text, 'SYSTEM RULES');
    // README: leave thinkingConfig unset. Sampling params are deprecated.
    assert.equal(body.generationConfig?.thinkingConfig, undefined);
    assert.equal(body.generationConfig?.temperature, undefined);
  });

  it('falls back to gemini-3.8-flash when Flash-Lite is out of quota', async (t) => {
    t.mock.method(console, 'warn', () => {});
    respond = (req, res) =>
      req.url.includes('flash-lite')
        ? sendJson(res, 429, geminiError(429, 'RESOURCE_EXHAUSTED'))
        : sendJson(res, 200, geminiResponse('fallback report'));

    const result = await generateText(request);

    assert.equal(result.model, 'gemini-3.8-flash');
    assert.equal(result.text, 'fallback report');
    assert.equal(server.requests.length, 2);
  });

  it('does not retry errors another model would not fix', async () => {
    respond = (_req, res) => sendJson(res, 400, geminiError(400, 'INVALID_ARGUMENT'));
    await assert.rejects(
      generateText(request),
      (error) => error instanceof ApiError && error.status === 400
    );
    assert.equal(server.requests.length, 1);
  });

  it('treats an empty answer as an error', async () => {
    respond = (_req, res) =>
      sendJson(res, 200, {
        candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'SAFETY' }],
      });
    await assert.rejects(generateText(request), /returned no text \(finish reason: SAFETY\)/);
  });

  it('can disable the fallback', async () => {
    process.env.GEMINI_FALLBACK_MODEL = '';
    assert.deepEqual(configuredModels(), ['gemini-3.5-flash-lite']);
    respond = (_req, res) => sendJson(res, 429, geminiError(429, 'RESOURCE_EXHAUSTED'));
    await assert.rejects(generateText(request), (error) => error instanceof ApiError);
    assert.equal(server.requests.length, 1);
  });

  it('explains a missing API key before calling anything', async () => {
    delete process.env.GEMINI_API_KEY;
    await assert.rejects(generateText(request), /GEMINI_API_KEY is not set/);
    assert.equal(server.requests.length, 0);
  });
});
