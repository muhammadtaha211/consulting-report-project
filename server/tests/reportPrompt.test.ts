import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeFinancials } from '../services/financialAnalysis';
import {
  SYSTEM_INSTRUCTION,
  buildReportPrompt,
  cleanReportMarkdown,
  extractRecommendation,
  type ReportContext,
} from '../services/reportPrompt';
import { article, yearsFor } from './fixtures';

function context(overrides: Partial<ReportContext> = {}): ReportContext {
  return {
    mode: 'detailed',
    company: { id: 'BC_1', name: 'Blue Cheese Inc' },
    currentYear: 2026,
    financials: analyzeFinancials(yearsFor('BC_1')),
    financialNotes: [],
    news: article(
      'Supplier Disruption Hits Cheese Production',
      'A key dairy supplier reported contamination issues.'
    ),
    newsNotes: [],
    ...overrides,
  };
}

describe('buildReportPrompt', () => {
  it('includes the exact figures, freshness caveat, article and template', () => {
    const prompt = buildReportPrompt(context());
    assert.match(prompt, /Write a DETAILED investment report for Blue Cheese Inc/);
    assert.match(prompt, /\| FY2021 \| 1,000 \| — \| 150 \| — \| 15\.0% \|/);
    assert.match(prompt, /\| FY2023 \| 1,250 \| \+8\.7% \| 180 \| \+10 \| 14\.4% \|/);
    assert.match(prompt, /3 years before the current year \(2026\)/);
    assert.match(prompt, /no figures for FY2024–FY2025/);
    assert.match(prompt, /Units and currency: not specified/);
    assert.match(prompt, /Rule-based financial rating: Strong/);
    assert.match(prompt, /"heading": "Supplier Disruption Hits Cheese Production"/);
    // The template comes pre-filled with the company and article heading.
    assert.match(prompt, /## Investment Report: Blue Cheese Inc/);
    assert.match(prompt, /\*\*Article:\*\* "Supplier Disruption Hits Cheese Production"/);
  });

  it('uses the short template for high-level reports', () => {
    const prompt = buildReportPrompt(context({ mode: 'high-level' }));
    assert.match(prompt, /Write a HIGH-LEVEL investment report/);
    assert.match(prompt, /### Investment Report: Blue Cheese Inc/);
    assert.match(prompt, /\*\*News article:\*\* Supplier Disruption Hits Cheese Production/);
    assert.doesNotMatch(prompt, /### Executive Summary/);
  });

  it('explains a missing article instead of inventing one', () => {
    const prompt = buildReportPrompt(
      context({
        news: null,
        newsNotes: ['The news API did not return an article for this company.'],
      })
    );
    assert.match(prompt, /<news[^>]*>\nUnavailable\.\n- The news API did not return/);
    assert.match(prompt, /no news article was available/);
    assert.doesNotMatch(prompt, /\*\*Article:\*\*/);
  });

  it('explains missing financials', () => {
    const prompt = buildReportPrompt(
      context({
        financials: null,
        financialNotes: ['The financial database could not be reached.'],
      })
    );
    assert.match(prompt, /<financials[^>]*>\nUnavailable\.\n- Data note: The financial database could not be reached\./);
    assert.match(prompt, /financial data is unavailable/);
    assert.doesNotMatch(prompt, /\| Fiscal year \|/);
  });

  it('passes unexpected API fields (e.g. newer figures) through to the LLM', () => {
    const prompt = buildReportPrompt(
      context({
        news: {
          ...article('Record year'),
          extraFields: { year: 2025, sales: 1400 },
        },
      })
    );
    assert.match(prompt, /"year": 2025,\n\s+"sales": 1400/);
  });

  it('keeps the system instruction free of per-request data', () => {
    assert.doesNotMatch(SYSTEM_INSTRUCTION, /Blue Cheese|BC_1/);
    assert.match(SYSTEM_INSTRUCTION, /never add a currency symbol/);
  });
});

describe('cleanReportMarkdown', () => {
  it('unwraps a fenced answer and drops chatter before the first heading', () => {
    const raw = '```markdown\n### Investment Report: X\n\n**Final Recommendation:** Invest\n```';
    assert.equal(
      cleanReportMarkdown(raw),
      '### Investment Report: X\n\n**Final Recommendation:** Invest'
    );
    assert.equal(
      cleanReportMarkdown('Sure! Here is the report:\n\n## Report\nBody'),
      '## Report\nBody'
    );
  });

  it('handles chatter around a fenced report', () => {
    const raw =
      'Here is your report:\n```markdown\n## Report\n\n**Final Recommendation:** Defer\n```\nLet me know if you need more!';
    assert.equal(cleanReportMarkdown(raw), '## Report\n\n**Final Recommendation:** Defer');
  });

  it('drops chatter after the final recommendation line', () => {
    assert.equal(
      cleanReportMarkdown('## Report\n\n**Final Recommendation:** Invest\n\nHope this helps!'),
      '## Report\n\n**Final Recommendation:** Invest'
    );
  });

  it('leaves a clean report untouched', () => {
    const report = '## Report\n\n| a | b |\n|---|---|\n| 1 | 2 |';
    assert.equal(cleanReportMarkdown(`  ${report}\n`), report);
  });
});

describe('extractRecommendation', () => {
  it('reads the final recommendation in the formats models produce', () => {
    assert.equal(extractRecommendation('**Final Recommendation:** Invest'), 'Invest');
    assert.equal(extractRecommendation('**Final Recommendation**: Don’t Invest'), "Don't Invest");
    assert.equal(extractRecommendation("**Final Recommendation:** Don't Invest"), "Don't Invest");
    assert.equal(extractRecommendation('**Final Recommendation:** Defer'), 'Defer');
    assert.equal(
      extractRecommendation('**Final Recommendation:** Defer\n...\n**Final Recommendation:** Invest'),
      'Invest'
    );
    assert.equal(extractRecommendation('No verdict here'), null);
  });
});
