// DEF-409: 読み込みの完了の待ち（`LOAD_EVENT`）の間に終わった要求と、load の直前まで終わっていなかった要求の数え（種類・Origin の別だけ。URL は書かない）。
import { describe, expect, it } from 'vitest';
import { LoadWaitRequests, type LoadWaitRequest } from '../../src/interaction/load-wait-requests.js';

const requestOf = (url: string, resourceType: string): LoadWaitRequest => ({ url: () => url, resourceType: () => resourceType });

describe('DEF-409: the requests of the wait for the load event', () => {
  it('counts the requests ended in the wait by kind and origin, the slowest one, and the ones still open at load', () => {
    let nowMs = 0;
    const tally = new LoadWaitRequests(() => nowMs, (url) => url.startsWith('http://site/'));
    const document = requestOf('http://site/', 'document');
    const early = requestOf('http://site/early.js', 'script');
    tally.started(document);
    tally.started(early);
    tally.ended(early, false);
    tally.received(early, 99);
    nowMs = 100;
    tally.documentResponded();
    const script = requestOf('http://cdn/a.js', 'script');
    const video = requestOf('http://site/v.mp4', 'media');
    const feed = requestOf('http://site/api', 'xhr');
    const font = requestOf('http://cdn/f.woff2', 'font');
    for (const request of [script, video, feed, font]) tally.started(request);
    nowMs = 150;
    tally.ended(document, false);
    tally.received(document, 2_000);
    nowMs = 400;
    tally.ended(video, false);
    tally.received(video, 50_000);
    nowMs = 900;
    tally.ended(script, true);
    tally.loaded();
    nowMs = 1_000;
    tally.ended(feed, false);
    tally.received(feed, 10);
    expect(tally.totals()).toEqual({
      'SAME:DOCUMENT': 1, 'SAME:DOCUMENT:bytes': 2_000, 'SAME:MEDIA': 1, 'SAME:MEDIA:bytes': 50_000, 'OUTSIDE:SCRIPT': 1, failed: 1,
      'pending:SAME:FETCH_XHR': 1, 'pending:OUTSIDE:FONT': 1, 'last:OUTSIDE:SCRIPT': 800, lastTook: 800,
    });
  });

  it('has nothing when the document did not answer', () => {
    const tally = new LoadWaitRequests(() => 0, () => true);
    const request = requestOf('http://site/', 'document');
    tally.started(request);
    tally.ended(request, false);
    tally.loaded();
    expect(tally.totals()).toEqual({});
  });
});
