// Thin wrapper around the Gemini API (@google/genai).
//
// - Model: gemini-3.5-flash-lite as the README asks, with an automatic fallback
//   to gemini-3.8-flash when Flash-Lite is out of quota or unavailable.
// - No thinkingConfig (README: keep the default minimal thinking) and no
//   temperature/topP/topK: Google says to leave them at their defaults on
//   Gemini 3 (3.6+ ignore them and will start rejecting them), so consistency
//   comes from the prompt and the report cache instead.

import { ApiError, GoogleGenAI } from '@google/genai';

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_FALLBACK_MODEL = 'gemini-3.8-flash';
const REQUEST_TIMEOUT_MS = 60_000;
/** Not found, rate limited / out of quota, or overloaded: worth trying another model. */
const FALLBACK_STATUSES = new Set([404, 429, 500, 503, 504]);

export interface LlmRequest {
  systemInstruction: string;
  prompt: string;
}

export interface LlmResult {
  text: string;
  model: string;
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    thinkingTokens?: number;
  };
}

/** The models to try, in order. Set GEMINI_FALLBACK_MODEL= (empty) to disable the fallback. */
export function configuredModels(): string[] {
  const primary = process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
  const fallbackSetting = process.env.GEMINI_FALLBACK_MODEL;
  const fallback =
    fallbackSetting === undefined
      ? DEFAULT_FALLBACK_MODEL
      : fallbackSetting.trim();
  return fallback && fallback !== primary ? [primary, fallback] : [primary];
}

function createClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not set. Add it to server/.env (free key: https://aistudio.google.com/app/apikey) and restart the server.'
    );
  }
  // GEMINI_BASE_URL is optional (a proxy/gateway, or a local mock in tests).
  const baseUrl = process.env.GEMINI_BASE_URL?.trim();
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: REQUEST_TIMEOUT_MS,
      ...(baseUrl ? { baseUrl } : {}),
    },
  });
}

export async function generateText(request: LlmRequest): Promise<LlmResult> {
  const client = createClient();
  const models = configuredModels();

  for (let i = 0; ; i++) {
    const model = models[i];
    try {
      const response = await client.models.generateContent({
        model,
        contents: request.prompt,
        config: { systemInstruction: request.systemInstruction },
      });

      const text = response.text?.trim();
      if (!text) {
        const reason = response.candidates?.[0]?.finishReason ?? 'unknown';
        throw new Error(`${model} returned no text (finish reason: ${reason})`);
      }
      const usage = response.usageMetadata;
      return {
        text,
        model,
        usage: {
          inputTokens: usage?.promptTokenCount,
          outputTokens: usage?.candidatesTokenCount,
          thinkingTokens: usage?.thoughtsTokenCount,
        },
      };
    } catch (error) {
      const nextModel = models[i + 1];
      const canFallBack =
        error instanceof ApiError &&
        FALLBACK_STATUSES.has(error.status) &&
        nextModel !== undefined;
      if (!canFallBack) throw error;
      console.warn(
        `[llm] ${model} failed with HTTP ${error.status}; retrying with ${nextModel}`
      );
    }
  }
}
