export interface SingleFlightController {
  run: (task: () => Promise<void>) => Promise<void>;
  isInFlight: () => boolean;
  reset: () => void;
}

/**
 * Ensures at most one execution of a polling/refresh task runs at a time.
 * Overlapping triggers are coalesced into a single follow-up run after the
 * active request finishes, preventing slow APIs from starving or canceling.
 */
export function createSingleFlightController(): SingleFlightController {
  let inFlight = false;
  let queued = false;
  let queuedTask: (() => Promise<void>) | null = null;
  let epoch = 0;

  const run = async (task: () => Promise<void>): Promise<void> => {
    if (inFlight) {
      queued = true;
      queuedTask = task;
      return;
    }

    const activeEpoch = epoch;
    inFlight = true;
    try {
      await task();
    } finally {
      if (epoch === activeEpoch) {
        inFlight = false;
        if (queued && queuedTask) {
          const nextTask = queuedTask;
          queued = false;
          queuedTask = null;
          await run(nextTask);
        }
      }
    }
  };

  return {
    run,
    isInFlight: () => inFlight,
    reset: () => {
      epoch += 1;
      inFlight = false;
      queued = false;
      queuedTask = null;
    },
  };
}
