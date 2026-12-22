import assert from 'node:assert/strict';
import test from 'node:test';

import type { ExamSession } from '@/src/domain';
import { isActiveSessionRequest, mergeMutatedSession } from './sessionState';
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

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('single-flight settles a drained running task when reset() runs before it resolves', async () => {
  const ctrl = createSingleFlightController();
  const taskA = createDeferred();
  const taskB = createDeferred();
  const events: string[] = [];

  const pA = ctrl.run(() => {
    events.push('A:start');
    return taskA.promise;
  });
  const pB = ctrl.run(() => {
    events.push('B:start');
    return taskB.promise;
  });

  // Finish A so drain() dequeues B and starts B
  taskA.resolve();
  await pA;
  await Promise.resolve();
  assert.deepEqual(events, ['A:start', 'B:start']);
  assert.equal(ctrl.isInFlight(), true);

  // reset() runs while B is already dequeued and executing
  let bSettled = false;
  const pBObserved = pB.then(() => {
    bSettled = true;
  });
  ctrl.reset();
  assert.equal(ctrl.isInFlight(), false);
  assert.equal(bSettled, false);

  // B finishes after reset(): its Promise MUST resolve rather than hang forever
  taskB.resolve();
  await pBObserved;
  assert.equal(bSettled, true);
  assert.equal(ctrl.isInFlight(), false);
});

test('single-flight settles a drained running task when reset() runs before it rejects', async () => {
  const ctrl = createSingleFlightController();
  const taskA = createDeferred();
  const taskB = createDeferred();
  let bStarted = false;

  const pA = ctrl.run(() => taskA.promise);
  const pB = ctrl.run(() => {
    bStarted = true;
    return taskB.promise;
  });

  // Finish A so drain() dequeues B and starts B
  taskA.resolve();
  await pA;
  await Promise.resolve();
  assert.equal(bStarted, true);
  assert.equal(ctrl.isInFlight(), true);

  ctrl.reset();
  assert.equal(ctrl.isInFlight(), false);

  // B rejects after reset(): its Promise MUST reject cleanly with B's error
  const boom = new Error('stale task failed');
  const settled = assert.rejects(pB, (err: unknown) => err === boom);
  taskB.reject(boom);
  await settled;
  assert.equal(ctrl.isInFlight(), false);
});

test('single-flight prevents stale post-reset task completion from affecting new generation', async () => {
  const ctrl = createSingleFlightController();
  const taskA = createDeferred();
  const taskB = createDeferred();
  const taskC = createDeferred();
  const taskD = createDeferred();
  const events: string[] = [];

  const pA = ctrl.run(() => {
    events.push('A:start');
    return taskA.promise;
  });
  const pB = ctrl.run(() => {
    events.push('B:start');
    return taskB.promise;
  });

  taskA.resolve();
  await pA;
  await Promise.resolve();
  assert.deepEqual(events, ['A:start', 'B:start']);

  // Reset generation, then start new task C and queue D in the new generation
  ctrl.reset();
  const pC = ctrl.run(() => {
    events.push('C:start');
    return taskC.promise;
  });
  const pD = ctrl.run(() => {
    events.push('D:start');
    return taskD.promise;
  });
  assert.deepEqual(events, ['A:start', 'B:start', 'C:start']);
  assert.equal(ctrl.isInFlight(), true);

  // Stale task B completes while C is still active: must NOT flip inFlight or drain D
  taskB.resolve();
  await pB;
  await Promise.resolve();
  assert.equal(ctrl.isInFlight(), true);
  assert.deepEqual(events, ['A:start', 'B:start', 'C:start']);

  // Completing C must now drain D normally
  taskC.resolve();
  await pC;
  await Promise.resolve();
  assert.deepEqual(events, ['A:start', 'B:start', 'C:start', 'D:start']);
  assert.equal(ctrl.isInFlight(), true);

  taskD.resolve();
  await pD;
  assert.equal(ctrl.isInFlight(), false);
});

test('single-flight reset() resolves all queued background and normal entries without running them', async () => {
  const ctrl = createSingleFlightController();
  const taskA = createDeferred();
  const started: string[] = [];

  const pA = ctrl.run(() => {
    started.push('A');
    return taskA.promise;
  });
  const pBg1 = ctrl.run(async () => { started.push('bg1'); }, { priority: 'background' });
  const pBg2 = ctrl.run(async () => { started.push('bg2'); }, { priority: 'background' });
  const pNorm1 = ctrl.run(async () => { started.push('norm1'); }, { priority: 'normal' });
  const pNorm2 = ctrl.run(async () => { started.push('norm2'); }, { priority: 'normal' });

  ctrl.reset();
  assert.equal(ctrl.isInFlight(), false);

  // All entries that were still queued must resolve immediately without executing
  await Promise.all([pBg1, pBg2, pNorm1, pNorm2]);
  assert.deepEqual(started, ['A']);

  taskA.resolve();
  await pA;
  assert.deepEqual(started, ['A']);
  assert.equal(ctrl.isInFlight(), false);
});

test('single-flight preserves background-coalescing and normal queue ordering across multiple entries', async () => {
  const ctrl = createSingleFlightController();
  const taskA = createDeferred();
  const taskN1 = createDeferred();
  const taskN2 = createDeferred();
  const started: string[] = [];

  const pA = ctrl.run(() => { started.push('A'); return taskA.promise; }, { priority: 'background' });
  const pBg1 = ctrl.run(async () => { started.push('bg1'); }, { priority: 'background' });
  const pN1 = ctrl.run(() => { started.push('N1'); return taskN1.promise; }, { priority: 'normal' });
  const pBg2 = ctrl.run(async () => { started.push('bg2'); }, { priority: 'background' });
  const pN2 = ctrl.run(() => { started.push('N2'); return taskN2.promise; }, { priority: 'normal' });

  taskA.resolve();
  await Promise.all([pA, pBg1, pBg2]);
  await Promise.resolve();
  assert.deepEqual(started, ['A', 'N1']);

  taskN1.resolve();
  await pN1;
  await Promise.resolve();
  assert.deepEqual(started, ['A', 'N1', 'N2']);

  taskN2.resolve();
  await pN2;
  assert.equal(ctrl.isInFlight(), false);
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

test('isActiveSessionRequest guards stale handleSaveExaminers across session switch, A->B->A, and unmount', async () => {
  // Active matching request
  assert.equal(isActiveSessionRequest('SES-A', 'SES-A', 1, 1), true);
  // Switched to another session
  assert.equal(isActiveSessionRequest('SES-B', 'SES-A', 2, 1), false);
  // Returned to SES-A (round-trip): old epoch 1 must still be rejected against epoch 3
  assert.equal(isActiveSessionRequest('SES-A', 'SES-A', 3, 1), false);
  // Unmounted component (activeSessionIdRef cleared to undefined)
  assert.equal(isActiveSessionRequest(undefined, 'SES-A', 4, 1), false);

  // Deterministic async simulation of handleSaveExaminers race during A -> B switch
  let activeSessionId: string | undefined = 'SES-A';
  let epoch = 1;
  let modalOpen = true;
  let saving = false;
  let actionError: string | null = null;
  let refreshedSessions: string[] = [];

  const saveDeferred = createDeferred();
  const runSave = async (targetSessionId: string) => {
    const requestEpoch = ++epoch;
    saving = true;
    actionError = null;
    try {
      await saveDeferred.promise;
      if (!isActiveSessionRequest(activeSessionId, targetSessionId, epoch, requestEpoch)) {
        return;
      }
      refreshedSessions.push(targetSessionId);
      modalOpen = false;
    } catch (err: any) {
      if (isActiveSessionRequest(activeSessionId, targetSessionId, epoch, requestEpoch)) {
        actionError = err.message;
      }
    } finally {
      if (isActiveSessionRequest(activeSessionId, targetSessionId, epoch, requestEpoch)) {
        saving = false;
      }
    }
  };

  const pSaveA = runSave('SES-A');
  assert.equal(saving, true);

  // Switch to SES-B and open a fresh modal there
  activeSessionId = 'SES-B';
  epoch += 1;
  saving = false;
  modalOpen = true;

  // Stale SES-A save resolves late: must NOT refresh, close SES-B modal, or mutate saving/error
  saveDeferred.resolve();
  await pSaveA;

  assert.deepEqual(refreshedSessions, []);
  assert.equal(modalOpen, true);
  assert.equal(saving, false);
  assert.equal(actionError, null);
});
