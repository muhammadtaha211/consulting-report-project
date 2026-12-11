// Tests the report flow with fake data sources and a fake LLM.
import assert from 'node:assert/strict';
import { after, before, describe, it, mock } from 'node:test';
import type { CompanyFinancials } from '../services/financialsService';
import type { LlmRequest, LlmResult } from '../services/llmService';
import type { NewsArticle } from '../services/newsService';
import { ReportCache } from '../services/reportCache';
import { SYSTEM_INSTRUCTION } from '../services/reportPrompt';
import { article, yearsFor } from './fixtures';

// reportService imports the Sequelize model, which requires DATABASE_URL to be
// set. Nothing here touches the database: all data sources are faked.
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = 'postgres://test:test@127.0.0.1:5432/unused';
}
const { createReportGenerator } = await import('../services/reportService');

const LLM_ANSWER =
  'Here is your report:\n```markdown\n### Investment Report: Blue Cheese Inc\n\n**Final Recommendation:** Invest\n```';

function setup() {
  const llmCalls: LlmRequest[] = [];
  const state = {
    news: (): Promise<NewsArticle> =>
      Promise.resolve(article('Blue Cheese Expands Retail Presence')),
    financials: (id: string): Promise<CompanyFinancials> =>
      Promise.resolve({ companyName: 'Blue Cheese Inc', years: yearsFor(id), issues: [] }),
    llm: (): Promise<LlmResult> =>
      Promise.resolve({ text: LLM_ANSWER, model: 'fake-model', usage: {} }),
  };
  const generator = createReportGenerator({
    getFinancials: (id) => state.financials(id),
    getNews: () => state.news(),
    generateText: (request) => {
      llmCalls.push(request);
      return state.llm();
    },
    cache: new ReportCache(),
    now: () => new Date('2026-12-11T12:00:00Z'),
  });
  return { generator, llmCalls, state };
}

describe('report generation', () => {
  before(() => {
    mock.method(console, 'log', () => {});
    mock.method(console, 'warn', () => {});
    mock.method(console, 'error', () => {});
  });
  after(() => mock.restoreAll());

  it('returns only the cleaned Markdown string', async () => {
    const { generator } = setup();
    const markdown = await generator.generate('Blue Cheese Inc', 'BC_1', 'high-level');
    assert.equal(
      markdown,
      '### Investment Report: Blue Cheese Inc\n\n**Final Recommendation:** Invest'
    );
  });

  it('sends both sources and the fixed system instruction to the LLM', async () => {
    const { generator, llmCalls } = setup();
    await generator.generate('Blue Cheese Inc', 'BC_1', 'detailed');
    assert.equal(llmCalls.length, 1);
    assert.equal(llmCalls[0].systemInstruction, SYSTEM_INSTRUCTION);
    assert.match(llmCalls[0].prompt, /Write a DETAILED investment report/);
    assert.match(llmCalls[0].prompt, /\| FY2023 \| 1,250 \|/);
    assert.match(llmCalls[0].prompt, /Blue Cheese Expands Retail Presence/);
  });

  it('reuses the report when the same article comes back (bonus)', async () => {
    const { generator, llmCalls, state } = setup();
    await generator.generate('Blue Cheese Inc', 'BC_1', 'high-level');
    await generator.generate('Blue Cheese Inc', 'BC_1', 'high-level');
    assert.equal(llmCalls.length, 1, 'same article, same mode: cached');

    await generator.generate('Blue Cheese Inc', 'BC_1', 'detailed');
    assert.equal(llmCalls.length, 2, 'different mode: new report');

    state.news = () => Promise.resolve(article('Supplier Disruption Hits Cheese Production'));
    await generator.generate('Blue Cheese Inc', 'BC_1', 'high-level');
    assert.equal(llmCalls.length, 3, 'different article: new report');

    state.news = () => Promise.resolve(article('Blue Cheese Expands Retail Presence'));
    await generator.generate('Blue Cheese Inc', 'BC_1', 'high-level');
    assert.equal(llmCalls.length, 3, 'stale article seen before: cached');
  });

  it('still writes a report when the news API fails, without leaking error details', async () => {
    const { generator, llmCalls, state } = setup();
    state.news = () => Promise.reject(new Error('News API returned HTTP 500: secret upstream detail'));
    await generator.generate('Blue Cheese Inc', 'BC_1', 'detailed');
    assert.equal(llmCalls.length, 1);
    assert.match(llmCalls[0].prompt, /The news API did not return an article/);
    assert.doesNotMatch(llmCalls[0].prompt, /secret upstream detail/);
  });

  it('still writes a report when the database fails', async () => {
    const { generator, llmCalls, state } = setup();
    state.financials = () => Promise.reject(new Error('connect ECONNREFUSED'));
    await generator.generate('Blue Cheese Inc', 'BC_1', 'detailed');
    assert.match(llmCalls[0].prompt, /The financial database could not be reached/);
    assert.match(llmCalls[0].prompt, /report for Blue Cheese Inc/, 'falls back to the requested name');
    assert.doesNotMatch(llmCalls[0].prompt, /ECONNREFUSED/);
  });

  it('skips the LLM when there is no data at all', async () => {
    const { generator, llmCalls, state } = setup();
    state.financials = () => Promise.resolve({ companyName: null, years: [], issues: [] });
    state.news = () => Promise.reject(new Error('HTTP 400'));
    const markdown = await generator.generate('Mystery Co', 'XYZ_99', 'high-level');
    assert.equal(llmCalls.length, 0);
    assert.match(markdown, /### Investment Report: Mystery Co/);
    assert.match(markdown, /\*\*Final Recommendation:\*\* Defer/);
  });

  it('prefers the company name stored in the database', async () => {
    const { generator, llmCalls } = setup();
    await generator.generate('Wrong Name', 'BC_1', 'high-level');
    assert.match(llmCalls[0].prompt, /### Investment Report: Blue Cheese Inc/);
  });

  it('validates the report type and company id', async () => {
    const { generator, llmCalls } = setup();
    assert.equal(
      (await generator.prepare('Blue Cheese Inc', 'BC_1', ' High Level ')).context.mode,
      'high-level'
    );
    await assert.rejects(generator.generate('X', 'BC_1', 'summary'), /Unsupported report type/);
    await assert.rejects(generator.generate('X', "BC_1'; DROP TABLE x;--", 'detailed'), /Invalid company ID/);
    assert.equal(llmCalls.length, 0);
  });

  it('does not cache a failed LLM call', async () => {
    const { generator, llmCalls, state } = setup();
    state.llm = () => Promise.reject(new Error('429 quota exceeded'));
    await assert.rejects(generator.generate('Blue Cheese Inc', 'BC_1', 'detailed'), /429/);
    state.llm = () => Promise.resolve({ text: '## Report\n**Final Recommendation:** Defer', model: 'fake', usage: {} });
    assert.match(await generator.generate('Blue Cheese Inc', 'BC_1', 'detailed'), /Defer/);
    assert.equal(llmCalls.length, 2);
  });
});
