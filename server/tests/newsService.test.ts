import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { fetchLatestNews, parseNewsArticle } from '../services/newsService';
import { sendJson, startServer, type TestServer } from './httpServer';

describe('parseNewsArticle', () => {
  it('accepts the API shape and keeps any extra fields', () => {
    assert.deepEqual(
      parseNewsArticle({ heading: ' Title ', content: 'Body', sales: 1400 }),
      { heading: 'Title', content: 'Body', extraFields: { sales: 1400 } }
    );
  });

  it('rejects anything without heading and content text', () => {
    assert.throws(() => parseNewsArticle(null), /not a JSON object/);
    assert.throws(() => parseNewsArticle([]), /not a JSON object/);
    assert.throws(() => parseNewsArticle({ title: 'x', content: 'y' }), /no "heading"/);
    assert.throws(() => parseNewsArticle({ heading: ' ', content: 'y' }), /no "heading"/);
  });
});

describe('fetchLatestNews (against a local stand-in for the news API)', () => {
  let server: TestServer;

  before(async () => {
    server = await startServer((request, response) => {
      const id = new URL(request.url, server.url).searchParams.get('id');
      if (id === 'BC_1') {
        sendJson(response, 200, { heading: 'Big News', content: 'Details.' });
      } else if (id === 'BROKEN') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('not json');
      } else {
        sendJson(response, 400, { error: 'Invalid or missing company ID' });
      }
    });
    process.env.NEWS_API_URL = `${server.url}/`;
  });

  after(async () => {
    delete process.env.NEWS_API_URL;
    await server.close();
  });

  it('returns the article', async () => {
    assert.deepEqual(await fetchLatestNews('BC_1'), {
      heading: 'Big News',
      content: 'Details.',
      extraFields: {},
    });
  });

  it("surfaces the API's own error message", async () => {
    await assert.rejects(
      fetchLatestNews('NOPE_99'),
      /HTTP 400: Invalid or missing company ID/
    );
  });

  it('rejects a body that is not an article', async () => {
    await assert.rejects(fetchLatestNews('BROKEN'), /not a JSON object/);
  });

  it('URL-encodes the company id', async () => {
    await assert.rejects(fetchLatestNews('A&B=C'));
    assert.equal(server.requests[server.requests.length - 1].url, '/?id=A%26B%3DC');
  });
});
