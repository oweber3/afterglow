'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FeedClient } = require('../lib/feed');

// Minimal fake WebSocket that the test drives by hand.
function fakeSocketClass() {
  const sockets = [];
  class FakeWS {
    constructor(url) {
      this.url = url;
      this.closed = false;
      sockets.push(this);
    }
    close() {
      this.closed = true;
      if (this.onclose) this.onclose();
    }
  }
  return { FakeWS, sockets };
}

test('emits typed messages and ignores junk', () => {
  const { FakeWS, sockets } = fakeSocketClass();
  const feed = new FeedClient('ws://x/ws', { WebSocketImpl: FakeWS });
  const got = [];
  feed.on('monitors', (m) => got.push(m.monitors.length));
  feed.on('message', (m) => got.push(m.type));
  feed.start();
  const ws = sockets[0];
  ws.onopen();
  ws.onmessage({ data: '{"v":1,"type":"monitors","monitors":[1,2]}' });
  ws.onmessage({ data: 'not json' });
  ws.onmessage({ data: '{"no":"type"}' });
  ws.onmessage({ data: '"string"' });
  ws.onmessage({ data: '{"v":1,"type":"future_type"}' });
  assert.deepEqual(got, ['monitors', 2, 'future_type']);
  feed.stop();
});

test('reconnects with backoff after a close, and stop() ends it', async () => {
  const { FakeWS, sockets } = fakeSocketClass();
  const feed = new FeedClient('ws://x/ws', { WebSocketImpl: FakeWS, minDelayMs: 10, maxDelayMs: 40 });
  let closes = 0;
  feed.on('close', () => closes++);
  feed.start();
  sockets[0].onclose();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(sockets.length, 2);
  assert.equal(closes, 1);
  feed.stop();
  assert.equal(sockets[1].closed, true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(sockets.length, 2);
});
