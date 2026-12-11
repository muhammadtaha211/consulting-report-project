import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReportCache } from '../services/reportCache';

describe('ReportCache', () => {
  it('creates once, then serves from cache', async () => {
    const cache = new ReportCache();
    let calls = 0;
    const create = async () => `report ${++calls}`;

    assert.deepEqual(await cache.getOrCreate('k', create), { value: 'report 1', cached: false });
    assert.deepEqual(await cache.getOrCreate('k', create), { value: 'report 1', cached: true });
    assert.deepEqual(await cache.getOrCreate('other', create), { value: 'report 2', cached: false });
    assert.equal(calls, 2);
  });

  it('shares one in-flight generation between identical requests', async () => {
    const cache = new ReportCache();
    let calls = 0;
    let release!: (value: string) => void;
    const create = () => {
      calls++;
      return new Promise<string>((resolve) => (release = resolve));
    };

    const first = cache.getOrCreate('k', create);
    const second = cache.getOrCreate('k', create);
    await new Promise((resolve) => setImmediate(resolve));
    release('report');

    assert.deepEqual(await first, { value: 'report', cached: false });
    assert.deepEqual(await second, { value: 'report', cached: true });
    assert.equal(calls, 1);
  });

  it('does not cache failures', async () => {
    const cache = new ReportCache();
    await assert.rejects(
      cache.getOrCreate('k', async () => {
        throw new Error('LLM down');
      }),
      /LLM down/
    );
    assert.equal(cache.size, 0);
    assert.deepEqual(await cache.getOrCreate('k', async () => 'ok'), { value: 'ok', cached: false });
  });

  it('expires entries after the TTL', async () => {
    let now = 0;
    const cache = new ReportCache({ ttlMs: 1000, now: () => now });
    await cache.getOrCreate('k', async () => 'old');
    now = 999;
    assert.equal((await cache.getOrCreate('k', async () => 'new')).value, 'old');
    now = 1000;
    assert.deepEqual(await cache.getOrCreate('k', async () => 'new'), { value: 'new', cached: false });
  });

  it('evicts the oldest entry beyond maxEntries', async () => {
    const cache = new ReportCache({ maxEntries: 2 });
    for (const key of ['a', 'b', 'c']) await cache.getOrCreate(key, async () => key);
    assert.equal(cache.size, 2);
    assert.equal((await cache.getOrCreate('a', async () => 'a again')).cached, false);
    assert.equal((await cache.getOrCreate('c', async () => 'c again')).cached, true);
  });
});
