import assert from 'node:assert/strict';
import test from 'node:test';

import type { ExamSession } from '@/src/domain';
import { mergeMutatedSession } from './sessionState';
import { createSingleFlightController } from '@/src/shared/lib/singleFlight';
import { canReplayEvidenceItem, filterEvidenceForScope } from '@/src/shared/ui/screen-evidence-guard';
import { listSecurityEvents } from '../services/sessionApi';

function makeSession(overrides: Partial<ExamSession> = {}): ExamSession {
  return {
    id: 'SES-1',
    name: 'Ca thi',
    room: 'A1',
    room_id: 'A1',
    gateway_id: 'GW-1',
    status: 'RUNNING',
    workstations: [],
    examiners: [{ id: 'u1', username: 'gt1', full_name: 'Giám thị 1', role: 'EXAMINER', is_active: true }],
    activity_log: [{ id: 'a1', timestamp: '2026-12-21T09:00:00Z', level: 'INFO', message: 'Started', source: 'BACKEND' }],
    security_events: [
      {
        event_id: 'evt-1',
        session_id: 'SES-1',
        agent_id: 'AGT-1',
        event_type: 'ENFORCEMENT_ACTION',
        severity: 'WARNING',
        category: 'FORBIDDEN_PROCESS',
        action: 'BLOCKED',
        occurred_at: '2026-12-21T09:00:00Z',
        payload: {},
      },
    ],
    security_events_total: 250,
    created_at: '2026-12-21T08:00:00Z',
    updated_at: '2026-12-21T09:00:00Z',
    ...overrides,
  };
}

test('P1-02: mergeMutatedSession preserves events, examiners, and total across mutation responses', () => {
  const prev = makeSession();
  const partialMutation = makeSession({
    status: 'RESTORING',
    gateway_restored: false,
    security_events: [],
    security_events_total: 0,
    examiners: [],
    activity_log: [],
    updated_at: '2026-12-21T10:00:00Z',
  });

  const merged = mergeMutatedSession(prev, partialMutation)!;
  assert.equal(merged.status, 'RESTORING');
  assert.equal(merged.updated_at, '2026-12-21T10:00:00Z');
  assert.equal(merged.security_events.length, 1);
  assert.equal(merged.security_events_total, 250);
  assert.equal(merged.examiners?.length, 1);
  assert.equal(merged.activity_log.length, 1);

  // Mutation from a different session ID must never overwrite current session
  const other = makeSession({ id: 'SES-OTHER', status: 'NORMAL' });
  assert.equal(mergeMutatedSession(prev, other), prev);
});

test('P1-03: evidence scoping blocks cross-agent leakage and REPLAY on error/forbidden/loading', () => {
  const mixed = [
    { id: 'ev-a', agent_id: 'AGT-A', replay_available: true },
    { id: 'ev-b', agent_id: 'AGT-B', replay_available: true },
  ];

  const scopedB = filterEvidenceForScope(mixed, 'AGT-B');
  assert.deepEqual(scopedB.map((i) => i.id), ['ev-b']);
  assert.deepEqual(filterEvidenceForScope(mixed, 'AGT-B', 'ev-a'), []);

  // Cross-agent replay blocked even if selected item is stale from AGT-A
  assert.equal(
    canReplayEvidenceItem({
      selected: mixed[0],
      agent: 'AGT-B',
      loading: false,
      forbidden: false,
      error: '',
      waiting: false,
    }),
    false,
  );
  // Blocked during loading, forbidden (403), error, or waiting
  assert.equal(
    canReplayEvidenceItem({ selected: mixed[1], agent: 'AGT-B', loading: true, forbidden: false, error: '', waiting: false }),
    false,
  );
  assert.equal(
    canReplayEvidenceItem({ selected: mixed[1], agent: 'AGT-B', loading: false, forbidden: true, error: '', waiting: false }),
    false,
  );
  assert.equal(
    canReplayEvidenceItem({ selected: mixed[1], agent: 'AGT-B', loading: false, forbidden: false, error: 'HTTP 500', waiting: false }),
    false,
  );
  assert.equal(
    canReplayEvidenceItem({ selected: mixed[1], agent: 'AGT-B', loading: false, forbidden: false, error: '', waiting: false }),
    true,
  );
});

test('P2-03: single-flight coalesces background polls without overwriting manual refresh or forceResync', async () => {
  const ctrl = createSingleFlightController();
  const started: string[] = [];
  const finished: string[] = [];
  let releaseFirst!: () => void;
  let releaseResync!: () => void;

  const first = ctrl.run(
    () =>
      new Promise<void>((resolve) => {
        started.push('bg-1');
        releaseFirst = () => {
          finished.push('bg-1');
          resolve();
        };
      }),
    { priority: 'background' },
  );
  // Fire overlapping background polls: coalesced to latest background tick
  const bg2 = ctrl.run(async () => { started.push('bg-2'); finished.push('bg-2'); }, { priority: 'background' });
  const bg3 = ctrl.run(async () => { started.push('bg-3'); finished.push('bg-3'); }, { priority: 'background' });

  assert.deepEqual(started, ['bg-1']);
  assert.equal(ctrl.isInFlight(), true);

  releaseFirst();
  await Promise.all([first, bg2, bg3]);
  assert.deepEqual(started, ['bg-1', 'bg-3']);
  assert.equal(ctrl.isInFlight(), false);

  // Manual forceResync queued during background poll MUST NOT be overwritten by later background poll
  let resyncResolved = false;
  let releaseBgActive!: () => void;
  const activeBg = ctrl.run(
    () =>
      new Promise<void>((resolve) => {
        started.push('bg-active');
        releaseBgActive = resolve;
      }),
    { priority: 'background' },
  );
  const resyncPromise = ctrl
    .run(
      () =>
        new Promise<void>((resolve) => {
          started.push('resync');
          releaseResync = () => {
            finished.push('resync');
            resolve();
          };
        }),
      { priority: 'normal' },
    )
    .then(() => {
      resyncResolved = true;
    });
  // Later background poll arrives after forceResync is queued
  const lateBg = ctrl.run(
    async () => {
      started.push('bg-late');
    },
    { priority: 'background' },
  );

  // Release active background poll; resyncPromise MUST still be pending while resync runs!
  releaseBgActive();
  await activeBg;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(resyncResolved, false);
  assert.equal(started.includes('resync'), true);
  assert.equal(started.includes('bg-late'), false);

  releaseResync();
  await Promise.all([resyncPromise, lateBg]);
  assert.equal(resyncResolved, true);
  assert.equal(finished.includes('resync'), true);

  // Route change reset isolates stale queued work
  let releaseOld!: () => void;
  const old = ctrl.run(
    () =>
      new Promise<void>((resolve) => {
        releaseOld = resolve;
      }),
  );
  ctrl.reset();
  assert.equal(ctrl.isInFlight(), false);
  releaseOld();
  await old;
});

test('P2-04: listSecurityEvents sends agent_id, offset, and limit cleanly', async () => {
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    },
    configurable: true,
  });

  const urls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(
      JSON.stringify({ items: [], total: 350, offset: 200, limit: 200 }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    const res = await listSecurityEvents('SES-1', { agent_id: 'AGT-005', offset: 200, limit: 200 });
    assert.equal(res.total, 350);
    assert.equal(res.offset, 200);
    assert.match(urls[0], /\/sessions\/SES-1\/security-events/);
    assert.match(urls[0], /agent_id=AGT-005/);
    assert.match(urls[0], /offset=200/);
    assert.match(urls[0], /limit=200/);
  } finally {
    globalThis.fetch = origFetch;
  }
});
