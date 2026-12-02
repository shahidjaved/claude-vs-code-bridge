import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApprovalQueue, type ApprovalRequest } from '../extension/src/security/approvalQueue.ts';

type Choice = 'allow' | 'session' | 'deny' | undefined;

/** A queue whose prompts and timers are driven by hand. */
function harness(timeoutMs = 1000) {
  const shown: { req: ApprovalRequest; resolve: (c: Choice) => void }[] = [];
  const timers: { fn: () => void; at: number; cleared: boolean }[] = [];
  let expiredClicks = 0;
  const queue = new ApprovalQueue({
    show: (req) => new Promise<Choice>((resolve) => shown.push({ req, resolve })),
    onExpiredClick: () => expiredClicks++,
    timeoutMs: () => timeoutMs,
    setTimer: ((fn: () => void, ms: number) => {
      const t = { fn, at: ms, cleared: false };
      timers.push(t);
      return t;
    }) as unknown as typeof setTimeout,
    clearTimer: ((t: { cleared: boolean }) => {
      t.cleared = true;
    }) as unknown as typeof clearTimeout,
  });
  const fireTimers = (): void => {
    for (const t of timers.splice(0)) if (!t.cleared) t.fn();
  };
  return { queue, shown, fireTimers, expired: () => expiredClicks };
}

const req = (method: 'formatDocument' | 'renameSymbol' = 'formatDocument') => ({ folder: 'f', method, category: 'edit' as const, summary: 'build' });
const flush = () => new Promise((r) => setImmediate(r));

test('shows one prompt at a time and resolves each request with its own answer', async () => {
  const h = harness();
  const a = h.queue.request(req());
  const b = h.queue.request(req('renameSymbol'));
  await flush();
  assert.equal(h.shown.length, 1);
  assert.equal(h.queue.pending().length, 2);
  h.shown[0].resolve('allow');
  assert.equal(await a, 'allow');
  await flush();
  assert.equal(h.shown.length, 2);
  assert.equal(h.shown[1].req.method, 'renameSymbol');
  h.shown[1].resolve('session');
  assert.equal(await b, 'session');
  assert.equal(h.queue.pending().length, 0);
});

test('no answer in time resolves timeout; a late click does nothing but notify', async () => {
  const h = harness();
  const a = h.queue.request(req());
  await flush();
  h.fireTimers();
  assert.equal(await a, 'timeout');
  h.shown[0].resolve('allow');
  await flush();
  assert.equal(h.expired(), 1);
  assert.equal(h.queue.pending().length, 0);
});

test('dismissing the notification without a choice leaves the request pending for the panel', async () => {
  const h = harness();
  const a = h.queue.request(req());
  await flush();
  h.shown[0].resolve(undefined);
  await flush();
  assert.equal(h.queue.pending().length, 1);
  assert.ok(h.queue.answer(h.queue.pending()[0].id, 'deny', h.queue.pending()[0].token));
  assert.equal(await a, 'deny');
});

test('the panel can answer while the notification is open; second answers are refused', async () => {
  const h = harness();
  const a = h.queue.request(req());
  await flush();
  const { id, token } = h.queue.pending()[0];
  assert.equal(h.queue.answer(id, 'deny', token), true);
  assert.equal(await a, 'deny');
  assert.equal(h.queue.answer(id, 'allow', token), false);
  h.shown[0].resolve('allow');
  await flush();
  assert.equal(h.expired(), 1);
});

test('the panel can answer a request that is still waiting behind another', async () => {
  const h = harness();
  const a = h.queue.request(req());
  const b = h.queue.request(req('renameSymbol'));
  await flush();
  const second = h.queue.pending()[1];
  assert.ok(h.queue.answer(second.id, 'allow', second.token));
  assert.equal(await b, 'allow');
  h.shown[0].resolve('deny');
  assert.equal(await a, 'deny');
  await flush();
  assert.equal(h.shown.length, 1, 'answered request is never shown');
});

test("an answer without the request's own token is refused (only the panel knows it)", async () => {
  const h = harness();
  const a = h.queue.request(req());
  await flush();
  const { id, token } = h.queue.pending()[0];
  assert.ok(token.length >= 16);
  assert.equal(h.queue.answer(id, 'allow', ''), false);
  assert.equal(h.queue.answer(id, 'allow', 'guess'), false);
  assert.equal(h.queue.pending().length, 1);
  assert.equal(h.queue.answer(id, 'deny', token), true);
  assert.equal(await a, 'deny');
});

test('a request whose caller went away is cancelled and leaves the queue', async () => {
  const h = harness();
  const ac = new AbortController();
  const a = h.queue.request(req(), ac.signal);
  await flush();
  ac.abort();
  assert.equal(await a, 'cancelled');
  assert.equal(h.queue.pending().length, 0);
  h.shown[0].resolve('allow');
  await flush();
  assert.equal(h.expired(), 1);
});

test('an already-aborted signal never queues the request', async () => {
  const h = harness();
  const ac = new AbortController();
  ac.abort();
  assert.equal(await h.queue.request(req(), ac.signal), 'cancelled');
  assert.equal(h.queue.pending().length, 0);
  assert.equal(h.shown.length, 0);
});
