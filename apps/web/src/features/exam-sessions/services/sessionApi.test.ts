import assert from 'node:assert/strict';
import test from 'node:test';

import { finishSession } from './sessionApi';

test('finishes or retries gateway restoration through the pipeline endpoint', async (t) => {
  const sessionStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: { getItem: () => null },
  });
  t.after(() => {
    if (sessionStorageDescriptor) {
      Object.defineProperty(globalThis, 'sessionStorage', sessionStorageDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'sessionStorage');
    }
  });

  const calls: Array<[string, string | undefined]> = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push([url, options.method]);
    const status = options.method === 'POST' ? 'RESTORING' : 'FINISHED';
    return Response.json({ status });
  });

  const pipeline = await finishSession({ id: 'pipeline', gateway_id: 'GW-1' });
  const managed = await finishSession({ id: 'managed', gateway_id: null });
  assert.equal(pipeline.session.status, 'RESTORING');
  assert.equal(managed.session.status, 'FINISHED');
  assert.deepEqual(calls, [
    ['/api/v1/sessions/pipeline/finish', 'POST'],
    ['/api/v1/sessions/managed/status', 'PATCH'],
  ]);
});
