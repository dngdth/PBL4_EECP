import assert from 'node:assert/strict';
import test from 'node:test';
import type { SecurityEvent } from '@/src/domain';
import { createUsbEventPoller, scopedUsbEvents, type UsbEventState } from './usbEvents';

const scope = { sessionId: 'SES-USB', agentId: 'AGT-001' };
function usb(overrides: Partial<SecurityEvent> = {}): SecurityEvent {
  return {
    event_id: 'usb-1', session_id: scope.sessionId, agent_id: scope.agentId,
    event_type: 'DEVICE_EVENT', category: 'USB_STORAGE', action: 'DETECTED', severity: 'WARNING',
    occurred_at: '2026-12-29T00:00:00Z', payload: { device_name: 'USB test', policy_usb_deny: true },
    ...overrides,
  };
}

test('USB panel only receives the selected agent/session and sorts its storage and monitor events', () => {
  const result = scopedUsbEvents([
    usb(), usb({ event_id: 'other-agent', agent_id: 'AGT-002' }),
    usb({ event_id: 'other-session', session_id: 'SES-OTHER' }),
    usb({ event_id: 'website', event_type: 'POLICY_VIOLATION', category: 'PROHIBITED_WEBSITE' }),
    usb({ event_id: 'other-device', category: 'OTHER_DEVICE' }),
    usb({ event_id: 'monitor', category: 'USB_MONITOR', occurred_at: '2026-12-29T00:01:00Z' }),
  ], scope);
  assert.deepEqual(result.map((event) => event.event_id), ['monitor', 'usb-1']);
});

test('USB refresh uses a dedicated DEVICE_EVENT/agent query and overlapping requests are coalesced', async () => {
  let complete!: (page: { items: SecurityEvent[] }) => void;
  const calls: unknown[][] = [];
  const states: UsbEventState[] = [];
  const poller = createUsbEventPoller(scope, (sessionId, params) => {
    calls.push([sessionId, params]);
    return new Promise((resolve) => { complete = resolve; });
  }, (state) => states.push(state));
  const first = poller.refresh();
  await poller.refresh();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['SES-USB', {
    agent_id: 'AGT-001', event_type: 'DEVICE_EVENT', limit: 100, offset: 0,
  }]);
  complete({ items: [usb()] });
  await first;
  assert.equal(states.at(-1)?.loading, false);
  assert.equal(states.at(-1)?.events[0].event_id, 'usb-1');
});

test('closing the modal or switching workstation ignores the previous pending USB response', async () => {
  let complete!: (page: { items: SecurityEvent[] }) => void;
  const states: UsbEventState[] = [];
  const poller = createUsbEventPoller(scope, () => new Promise((resolve) => {
    complete = resolve;
  }), (state) => states.push(state));
  const request = poller.refresh();
  poller.dispose();
  complete({ items: [usb()] });
  await request;
  await poller.refresh();
  assert.equal(states.length, 1);
  assert.deepEqual(states[0].events, []);
});

test('an authorization failure clears old USB evidence and can recover on a later refresh', async () => {
  let denied = false;
  const states: UsbEventState[] = [];
  const poller = createUsbEventPoller(scope, async () => {
    if (denied) throw { statusCode: 403 };
    return { items: [usb()] };
  }, (state) => states.push(state));
  await poller.refresh();
  denied = true;
  await poller.refresh();
  assert.deepEqual(states.at(-1)?.events, []);
  assert.match(states.at(-1)?.error || '', /không có quyền/);
  denied = false;
  await poller.refresh();
  assert.equal(states.at(-1)?.error, null);
  assert.equal(states.at(-1)?.events.length, 1);
});
