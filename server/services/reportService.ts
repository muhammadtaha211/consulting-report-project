// Entry point for the "Generate Report" button.
//
// Flow:
//   1. Validate the input.
//   2. Fetch the DB financials and the news article in parallel. If one source
//      fails, the report is still written and the gap is explained.
//   3. Pre-compute the financial metrics and build the prompt (reportPrompt.ts).
//   4. Reuse a cached report when the inputs are identical (same article, same
//      figures, same mode); otherwise call the LLM.
//   5. Return only the cleaned Markdown string.

import { createHash } from 'node:crypto';
import { analyzeFinancials, type FinancialAnalysis } from './financialAnalysis';
import {
  getCompanyFinancials,
  type CompanyFinancials,
} from './financialsService';
import {
  generateText,
  type LlmRequest,
  type LlmResult,
} from './llmService';
import { fetchLatestNews, type NewsArticle } from './newsService';
import { ReportCache } from './reportCache';
import {
  SYSTEM_INSTRUCTION,
  buildReportPrompt,
  cleanReportMarkdown,
  extractRecommendation,
  type ReportContext,
  type ReportMode,
} from './reportPrompt';

export interface ReportDependencies {
  getFinancials: (companyId: string) => Promise<CompanyFinancials>;
  getNews: (companyId: string) => Promise<NewsArticle>;
  generateText: (request: LlmRequest) => Promise<LlmResult>;
  cache: ReportCache;
  now: () => Date;
}

export interface PreparedReport {
  context: ReportContext;
  request: LlmRequest;
}

export function parseReportMode(reportType: unknown): ReportMode {
  const normalized = String(reportType ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-');
  if (normalized === 'high-level' || normalized === 'detailed') {
    return normalized;
  }
  throw new Error(
    `Unsupported report type "${String(reportType)}" (expected "high-level" or "detailed")`
  );
}

export function parseCompanyId(companyId: unknown): string {
  const id = String(companyId ?? '').trim();
  if (!/^[A-Za-z0-9_-]{1,50}$/.test(id)) {
    throw new Error(`Invalid company ID "${String(companyId)}"`);
  }
  return id;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Used when neither source has anything: no point paying for an LLM call. */
function noDataReport({
  mode,
  company,
  financialNotes,
  newsNotes,
}: ReportContext): string {
  const heading = mode === 'detailed' ? '##' : '###';
  return [
    `${heading} Investment Report: ${company.name}`,
    '',
    `Neither financial records nor news could be retrieved for company ID \`${company.id}\`, so there is nothing to base an assessment on.`,
    '',
    ...[...financialNotes, ...newsNotes].map((note) => `- ${note}`),
    '',
    '**Final Recommendation:** Defer',
  ].join('\n');
}

export function createReportGenerator(deps: ReportDependencies) {
  /** Gathers the data and builds the exact LLM request, without calling the LLM. */
  async function prepare(
    companyName: string,
    companyId: string,
    reportType: string
  ): Promise<PreparedReport> {
    const mode = parseReportMode(reportType);
    const id = parseCompanyId(companyId);

    const [financialsResult, newsResult] = await Promise.allSettled([
      deps.getFinancials(id),
      deps.getNews(id),
    ]);

    // Failure details go to the server log. The prompt (and so the client's
    // report) only gets a plain-language note.
    let financials: FinancialAnalysis | null = null;
    let dbCompanyName: string | null = null;
    const financialNotes: string[] = [];
    if (financialsResult.status === 'fulfilled') {
      dbCompanyName = financialsResult.value.companyName;
      financials = analyzeFinancials(financialsResult.value.years);
      financialNotes.push(...financialsResult.value.issues);
      if (!financials) {
        financialNotes.push(
          `The database has no financial records for company ID ${id}.`
        );
      }
    } else {
      console.warn(
        `[report] ${id}: financial data unavailable: ${errorMessage(financialsResult.reason)}`
      );
      financialNotes.push('The financial database could not be reached.');
    }

    let news: NewsArticle | null = null;
    const newsNotes: string[] = [];
    if (newsResult.status === 'fulfilled') {
      news = newsResult.value;
    } else {
      console.warn(
        `[report] ${id}: news unavailable: ${errorMessage(newsResult.reason)}`
      );
      newsNotes.push('The news API did not return an article for this company.');
    }

    const context: ReportContext = {
      mode,
      company: {
        id,
        name: dbCompanyName || String(companyName ?? '').trim() || id,
      },
      currentYear: deps.now().getFullYear(),
      financials,
      financialNotes,
      news,
      newsNotes,
    };
    return {
      context,
      request: {
        systemInstruction: SYSTEM_INSTRUCTION,
        prompt: buildReportPrompt(context),
      },
    };
  }

  async function generate(
    companyName: string,
    companyId: string,
    reportType: string
  ): Promise<string> {
    const label = `${String(companyId)} (${String(reportType)})`;
    try {
      const { context, request } = await prepare(
        companyName,
        companyId,
        reportType
      );
      if (!context.financials && !context.news) {
        console.warn(`[report] ${label}: no data from either source`);
        return noDataReport(context);
      }

      // The report is a function of the prompt, so identical prompts (same
      // article, figures and mode) can share one report.
      const cacheKey = createHash('sha256')
        .update(`${request.systemInstruction}\n\n${request.prompt}`)
        .digest('hex');
      const startedAt = Date.now();

      const { value: markdown, cached } = await deps.cache.getOrCreate(
        cacheKey,
        async () => {
          const result = await deps.generateText(request);
          const cleaned = cleanReportMarkdown(result.text);
          if (!cleaned) throw new Error('The LLM returned an empty report');
          const { inputTokens, outputTokens, thinkingTokens } = result.usage;
          console.log(
            `[report] ${label}: generated by ${result.model} in ${((Date.now() - startedAt) / 1000).toFixed(1)}s ` +
              `(tokens: ${inputTokens ?? '?'} in, ${outputTokens ?? '?'} out, ${thinkingTokens ?? 0} thinking)`
          );
          return cleaned;
        }
      );

      const article = context.news
        ? `"${context.news.heading}"`
        : 'no article';
      console.log(
        `[report] ${label}: ${cached ? 'served from cache' : 'new report'}, ` +
          `article ${article}, recommendation: ${extractRecommendation(markdown) ?? 'not found'}`
      );
      return markdown;
    } catch (error) {
      console.error(`[report] ${label}: failed: ${errorMessage(error)}`);
      throw error;
    }
  }

  return { prepare, generate };
}

const reportGenerator = createReportGenerator({
  getFinancials: getCompanyFinancials,
  getNews: fetchLatestNews,
  generateText,
  cache: new ReportCache(),
  now: () => new Date(),
});

export const generateReportMarkdown = async (
  companyName: string,
  companyId: string,
  reportType: string
): Promise<string> =>
  reportGenerator.generate(companyName, companyId, reportType);

/** The exact LLM request a report would use (see `npm run preview-prompt`). */
export const previewReportRequest = async (
  companyId: string,
  reportType: string
): Promise<PreparedReport> => reportGenerator.prepare('', companyId, reportType);
