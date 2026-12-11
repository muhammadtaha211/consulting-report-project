// Client for the workshop news API. Each call returns ONE random article from
// a small pool per company (3 per company when sampled):
//   GET https://news-api.jona-581.workers.dev/?id=BC_1
//   200 -> {"heading": "...", "content": "..."}
//   400 -> {"error": "Invalid or missing company ID"}

const DEFAULT_NEWS_API_URL = 'https://news-api.jona-581.workers.dev/';
const REQUEST_TIMEOUT_MS = 10_000;

export interface NewsArticle {
  heading: string;
  content: string;
  /**
   * Any other fields the API sends. None have been seen so far, but the brief
   * says the API may carry newer financial figures, so they are passed through
   * to the LLM instead of being dropped.
   */
  extraFields: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Fetches the current article for a company. Throws if none can be read. */
export async function fetchLatestNews(companyId: string): Promise<NewsArticle> {
  const url = new URL(process.env.NEWS_API_URL || DEFAULT_NEWS_API_URL);
  url.searchParams.set('id', companyId);

  const response = await fetch(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => undefined);

  if (!response.ok) {
    const apiMessage =
      isRecord(body) && typeof body.error === 'string'
        ? body.error
        : response.statusText;
    throw new Error(`News API returned HTTP ${response.status}: ${apiMessage}`);
  }
  return parseNewsArticle(body);
}

/** Validates the API payload and keeps any unexpected fields. */
export function parseNewsArticle(body: unknown): NewsArticle {
  if (!isRecord(body)) {
    throw new Error('News API response is not a JSON object');
  }
  const { heading, content, ...extraFields } = body;
  if (
    typeof heading !== 'string' ||
    heading.trim() === '' ||
    typeof content !== 'string' ||
    content.trim() === ''
  ) {
    throw new Error('News API response has no "heading" or "content" text');
  }
  return { heading: heading.trim(), content: content.trim(), extraFields };
}
