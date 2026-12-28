export type SingleFlightPriority = 'normal' | 'background';

export interface SingleFlightRunOptions {
  priority?: SingleFlightPriority;
}

export interface SingleFlightController {
  run: (task: () => Promise<void>, options?: SingleFlightRunOptions) => Promise<void>;
  isInFlight: () => boolean;
  reset: () => void;
}

interface QueuedEntry {
  task: () => Promise<void>;
  priority: SingleFlightPriority;
  resolve: () => void;
  reject: (reason?: unknown) => void;
}

/**
 * Ensures at most one execution of a polling/refresh task runs at a time.
 * Background triggers never overwrite queued manual/resync ('normal') tasks,
 * and a caller's returned Promise resolves/rejects only after its task actually
 * finishes (or is invalidated via reset()).
 */
export function createSingleFlightController(): SingleFlightController {
  let inFlight = false;
  let queuedBg: QueuedEntry | null = null;
  let queuedNormals: QueuedEntry[] = [];
  let epoch = 0;

  const executeEntry = async (
    task: () => Promise<void>,
    activeEpoch: number,
  ): Promise<void> => {
    inFlight = true;
    try {
      await task();
    } finally {
      if (epoch === activeEpoch) {
        inFlight = false;
        void drain();
      }
    }
  };

  const drain = async (): Promise<void> => {
    if (inFlight) return;
    const next = queuedNormals.length > 0 ? queuedNormals.shift()! : queuedBg;
    if (!next) return;
    if (next === queuedBg) {
      queuedBg = null;
    }
    const activeEpoch = epoch;
    try {
      await executeEntry(next.task, activeEpoch);
      // Always settle an already-started entry's Promise even if reset() bumped
      // epoch while it was running. Epoch only guards scheduler state inside
      // executeEntry() so stale tasks never touch inFlight or drain() new work.
      next.resolve();
    } catch (err) {
      next.reject(err);
    }
  };

  const run = (
    task: () => Promise<void>,
    options?: SingleFlightRunOptions,
  ): Promise<void> => {
    const priority: SingleFlightPriority = options?.priority ?? 'normal';

    if (!inFlight) {
      const activeEpoch = epoch;
      return executeEntry(task, activeEpoch);
    }

    if (priority === 'background') {
      // Never displace a queued manual/resync task with background polling.
      if (queuedNormals.length > 0) {
        return Promise.resolve();
      }
      if (queuedBg) {
        queuedBg.task = task;
        return new Promise<void>((resolve, reject) => {
          const prevResolve = queuedBg!.resolve;
          const prevReject = queuedBg!.reject;
          queuedBg!.resolve = () => {
            prevResolve();
            resolve();
          };
          queuedBg!.reject = (err) => {
            prevReject(err);
            reject(err);
          };
        });
      }
      return new Promise<void>((resolve, reject) => {
        queuedBg = { task, priority: 'background', resolve, reject };
      });
    }

    // Explicit manual / forceResync call: drop stale queued background poll and
    // run this task in full once the active request settles.
    if (queuedBg) {
      queuedBg.resolve();
      queuedBg = null;
    }
    return new Promise<void>((resolve, reject) => {
      queuedNormals.push({ task, priority: 'normal', resolve, reject });
    });
  };

  return {
    run,
    isInFlight: () => inFlight,
    reset: () => {
      epoch += 1;
      inFlight = false;
      if (queuedBg) {
        queuedBg.resolve();
        queuedBg = null;
      }
      const pending = queuedNormals;
      queuedNormals = [];
      for (const entry of pending) {
        entry.resolve();
      }
    },
  };
}
