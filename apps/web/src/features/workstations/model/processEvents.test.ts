import assert from 'node:assert/strict';
import test from 'node:test';
import type { SecurityEvent } from '@/src/domain';
import { createProcessEventPoller, scopedProcessEvents } from './processEvents';
import type { EventState } from './securityEventPolling';

const scope = { sessionId: 'SES-1', agentId: 'AGT-001' };
const processEvent: SecurityEvent = {
  event_id: 'process-1', session_id: scope.sessionId, agent_id: scope.agentId,
  event_type: 'FORBIDDEN_PROCESS_DETECTED', category: 'FORBIDDEN_PROCESS', action: 'DETECTED',
  severity: 'WARNING', occurred_at: '2026-12-29T00:00:00Z', payload: { process_name: 'zalo.exe' },
};

test('process alerts query both detection and enforcement separately from noisy website events', async () => {
  const calls: string[] = [];
  const states: EventState[] = [];
  const poller = createProcessEventPoller(scope, async (sessionId, query) => {
    assert.equal(sessionId, scope.sessionId);
    assert.equal(query.agent_id, scope.agentId);
    calls.push(query.event_type);
    return { items: [{ ...processEvent, event_id: query.event_type, event_type: query.event_type }] };
  }, (state) => states.push(state));
  await poller.refresh();
  assert.deepEqual(calls, ['FORBIDDEN_PROCESS_DETECTED', 'ENFORCEMENT_ACTION']);
  assert.equal(states.at(-1)?.events.length, 2);
  assert.equal(states.at(-1)?.error, null);
  assert.equal(scopedProcessEvents([
    processEvent, { ...processEvent, agent_id: 'AGT-002' },
    { ...processEvent, session_id: 'OTHER' },
    { ...processEvent, category: 'FIREWALL_INTEGRITY' },
  ], scope).length, 1);
});

test('process polling clears alerts on authorization failure and stops after disposal', async () => {
  const states: EventState[] = [];
  let fail = false;
  const poller = createProcessEventPoller(scope, async () => {
    if (fail) throw { statusCode: 403 };
    return { items: [processEvent] };
  }, (state) => states.push(state));
  await poller.refresh();
  fail = true;
  await poller.refresh();
  assert.deepEqual(states.at(-1)?.events, []);
  assert.match(states.at(-1)?.error || '', /không có quyền/);
  poller.dispose();
  const count = states.length;
  await poller.refresh();
  assert.equal(states.length, count);
});
