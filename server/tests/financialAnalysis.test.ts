import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  analyzeFinancials,
  normalizeFinancialRows,
  trendOf,
} from '../services/financialAnalysis';
import { rawRowsFor, yearsFor } from './fixtures';

describe('normalizeFinancialRows', () => {
  it('turns the string NUMERIC values Sequelize returns into numbers', () => {
    const { years, issues } = normalizeFinancialRows(rawRowsFor('NR_4'));
    assert.deepEqual(years, [
      { year: 2021, sales: 500, profit: -100 },
      { year: 2022, sales: 750, profit: -50 },
      { year: 2023, sales: 1200, profit: 20 },
    ]);
    assert.deepEqual(issues, []);
    // The trap this avoids: '500' + '750' === '500750'.
    assert.equal(
      years.reduce((sum, y) => sum + y.sales, 0),
      2450
    );
  });

  it('sorts by year, skips unreadable rows and reports duplicates and gaps', () => {
    const { years, issues } = normalizeFinancialRows([
      { year: 2023, sales: '10', profit: '1' },
      { year: 2020, sales: 'abc', profit: '1' },
      { year: 2021, sales: '5', profit: '1' },
      { year: 2023, sales: '12', profit: '2' },
    ]);
    assert.deepEqual(years, [
      { year: 2021, sales: 5, profit: 1 },
      { year: 2023, sales: 12, profit: 2 },
    ]);
    assert.equal(issues.length, 3);
    assert.match(issues[0], /unreadable/);
    assert.match(issues[1], /FY2023 appears more than once/);
    assert.match(issues[2], /no figures for FY2022/);
  });
});

describe('trendOf', () => {
  it('classifies series', () => {
    assert.equal(trendOf([1, 2, 3]), 'rising');
    assert.equal(trendOf([3, 2, 1]), 'falling');
    assert.equal(trendOf([2, 2, 2]), 'flat');
    assert.equal(trendOf([50, -30, -20]), 'mixed');
    assert.equal(trendOf([5]), 'single year');
  });
});

describe('analyzeFinancials', () => {
  it('pre-computes YoY changes and margins', () => {
    const analysis = analyzeFinancials(yearsFor('NR_4'));
    assert.ok(analysis);
    const [fy21, fy22, fy23] = analysis.years;
    assert.equal(fy21.salesChangePct, null);
    assert.equal(fy21.profitChange, null);
    assert.equal(fy22.salesChangePct, 50);
    assert.equal(fy23.salesChangePct, 60);
    assert.equal(fy23.profitChange, 70);
    assert.equal(fy21.marginPct, -20);
    assert.ok(Math.abs((fy23.marginPct ?? 0) - 1.6667) < 0.001);
    assert.equal(analysis.totalSalesChangePct, 140);
    assert.equal(analysis.profitableYears, 1);
    assert.equal(analysis.latest.year, 2023);
  });

  it('rates every company in the workshop DB as expected', () => {
    const expected: Record<string, string> = {
      BC_1: 'Strong', // sales and profit up every year
      QP_2: 'Weak', // sales and profit slipping
      EF_3: 'Mixed', // sales growing but loss-making
      NR_4: 'Improving', // fast growth, just turned profitable
      SSE_5: 'Strong', // slow but steady
      BBF_6: 'Weak', // declining into a loss
      ACS_7: 'Improving', // growth, turned profitable
      CWAR_8: 'Weak', // declining into a loss
      HAIL_9: 'Strong', // strong growth and profit
      VRM_10: 'Weak', // slowly declining
    };
    for (const [companyId, rating] of Object.entries(expected)) {
      assert.equal(
        analyzeFinancials(yearsFor(companyId))?.rating,
        rating,
        companyId
      );
    }
  });

  it('explains the rating in words', () => {
    assert.match(
      analyzeFinancials(yearsFor('BBF_6'))?.ratingReason ?? '',
      /both sales and profit fell in FY2023, ending in a loss/
    );
    assert.match(
      analyzeFinancials(yearsFor('EF_3'))?.ratingReason ?? '',
      /signals conflict.*loss-making in FY2023/
    );
  });

  it('handles a single year and no data', () => {
    const single = analyzeFinancials([{ year: 2023, sales: 100, profit: 10 }]);
    assert.equal(single?.rating, 'Mixed');
    assert.match(single?.ratingReason ?? '', /no trend/);
    assert.equal(analyzeFinancials([]), null);
  });
});
