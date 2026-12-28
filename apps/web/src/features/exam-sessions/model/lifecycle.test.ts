import assert from 'node:assert/strict';
import test from 'node:test';

import { getSessionHeaderActions } from './lifecycle';
import { deployPolicy, finishSession, startSession } from '../services/sessionApi';

function installMockStorage() {
  const store = new Map<string, string>();
  const sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
  Object.defineProperty(globalThis, 'sessionStorage', { value: sessionStorage, configurable: true });
}

test('pipeline session action matrix matches Backend ExamSession rules', () => {
  const created = getSessionHeaderActions({ status: 'CREATED', gatewayId: 'GW-1', hasPolicy: false });
  assert.equal(created.canDeployPolicy, true);
  assert.equal(created.canMarkReady, false);
  assert.equal(created.canIntervene, false);
  assert.equal(created.canFinish, false);

  const preflight = getSessionHeaderActions({ status: 'PREFLIGHT', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(preflight.canDeployPolicy, false); // Backend only allows deploy at CREATED or DEGRADED
  assert.equal(preflight.canForceStart, false); // Backend rejects force-start from PREFLIGHT
  assert.equal(preflight.canStartNormally, false);
  assert.equal(preflight.canFinish, false);

  const deploying = getSessionHeaderActions({ status: 'DEPLOYING', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(deploying.canDeployPolicy, false);

  const degraded = getSessionHeaderActions({ status: 'DEGRADED', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(degraded.canDeployPolicy, true);
  assert.equal(degraded.canForceStart, true); // Backend allows force-start ONLY from DEGRADED
  assert.equal(degraded.canStartNormally, false);
  assert.equal(degraded.canFinish, false);

  const ready = getSessionHeaderActions({ status: 'READY', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(ready.canDeployPolicy, false);
  assert.equal(ready.canStartNormally, true);
  assert.equal(ready.canForceStart, false);
  assert.equal(ready.canFinish, false);

  const running = getSessionHeaderActions({ status: 'RUNNING', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(running.canFinish, true);
  assert.equal(running.canDeployPolicy, false);
  assert.equal(running.canIntervene, false);

  const restoring = getSessionHeaderActions({ status: 'RESTORING', gatewayId: 'GW-1', hasPolicy: true });
  assert.equal(restoring.canFinish, false);
  assert.equal(restoring.canDeployPolicy, false);
});

test('management session action matrix permits PATCH transitions and finish', () => {
  const createdWithPolicy = getSessionHeaderActions({ status: 'CREATED', gatewayId: null, hasPolicy: true });
  assert.equal(createdWithPolicy.canDeployPolicy, true);
  assert.equal(createdWithPolicy.canMarkReady, true);
  assert.equal(createdWithPolicy.canIntervene, true);
  assert.equal(createdWithPolicy.canFinish, true);
  assert.equal(createdWithPolicy.canForceStart, false);

  const readyMgmt = getSessionHeaderActions({ status: 'READY', gatewayId: null, hasPolicy: true });
  assert.equal(readyMgmt.canDeployPolicy, false);

  const finished = getSessionHeaderActions({ status: 'FINISHED', gatewayId: null, hasPolicy: true });
  assert.equal(finished.canRetryRestore, true);
  assert.equal(finished.canIntervene, false);
  assert.equal(finished.canFinish, false);
  assert.equal(finished.canDeployPolicy, false);
});

test('finishSession routes pipeline sessions to POST /finish and management sessions to PATCH /status', async () => {
  installMockStorage();
  const calls: Array<{ url: string; method: string; body: string }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: String(init?.method || 'GET'),
      body: String(init?.body || ''),
    });
    return new Response(
      JSON.stringify({ id: 'SES-1', status: 'RESTORING', gateway_id: 'GW-1', name: 'Test', room: 'A1', agents: [], workstations: {} }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }) as typeof fetch;

  try {
    await finishSession('SES-1', true);
    assert.equal(calls[0].url, '/api/v1/sessions/SES-1/finish');
    assert.equal(calls[0].method, 'POST');

    await finishSession('SES-2', false);
    assert.equal(calls[1].url, '/api/v1/sessions/SES-2/status');
    assert.equal(calls[1].method, 'PATCH');
    assert.match(calls[1].body, /FINISHED/);

    await startSession('SES-3', true);
    assert.equal(calls[2].url, '/api/v1/sessions/SES-3/start');
    assert.equal(calls[2].method, 'POST');
    assert.match(calls[2].body, /"force":false/);

    // Explicit empty allow/deny lists must NOT be silently populated with hardcoded .exe names
    await deployPolicy('SES-4', {
      policy_name: 'EMPTY_LISTS',
      strict_mode: true,
      network_lockdown: false,
      usb_storage_blocked: false,
      allowed_processes: [],
      denied_processes: [],
    });
    assert.equal(calls[3].url, '/api/v1/sessions/SES-4/policy/deploy');
    assert.doesNotMatch(calls[3].body, /exam-browser\.exe/);
    assert.doesNotMatch(calls[3].body, /chatgpt\.exe/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
