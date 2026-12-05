/**
 * Automated broadcast scheduler (Assembly Bible Phase 4, item 15).
 *
 * A tick loop that runs inside the always-on API process on Hermes. It
 * fires due schedules by starting a worker job from the stored project
 * (no phone or computer connected) and stops live ones when their
 * duration elapses. Schedules live in the durable broadcast store, so a
 * restart does not lose them — a schedule whose start time passed while
 * the API was down fires on the next tick (late start, recorded in
 * lastError-free `startedLateMs` on the schedule is not kept; the start
 * is simply recorded with its actual start time).
 *
 * The start/stop functions are injectable so the tick logic is unit-
 * tested without a worker; production wires
 * server/commercial/broadcastControl.js.
 */
export const createBroadcastScheduler = ({
  store,
  startBroadcast,
  stopBroadcast,
  now = () => Date.now(),
  tickMs = 30_000,
  onEvent = () => {},
} = {}) => {
  if (!store) throw new Error("A broadcast project store is required.");
  if (typeof startBroadcast !== "function") throw new Error("startBroadcast is required.");
  if (typeof stopBroadcast !== "function") throw new Error("stopBroadcast is required.");

  let timer = null;

  const tick = async () => {
    const current = now();
    for (const schedule of store.listActiveSchedules()) {
      if (schedule.status === "scheduled") {
        if (new Date(schedule.startAt).getTime() > current) continue;
        try {
          const started = await startBroadcast({ schedule, uid: schedule.userId });
          store.updateSchedule(schedule.id, {
            status: "live",
            sessionId: started.sessionId || null,
            jobId: started.jobId || null,
            lastError: null,
          });
          onEvent({ type: "schedule-started", scheduleId: schedule.id, sessionId: started.sessionId });
        } catch (error) {
          store.updateSchedule(schedule.id, {
            status: "failed",
            lastError: error?.message || "Automated broadcast failed to start.",
          });
          onEvent({ type: "schedule-failed", scheduleId: schedule.id, error: error?.message });
        }
        continue;
      }
      if (schedule.status === "live") {
        const endAt =
          new Date(schedule.startAt).getTime() + Number(schedule.durationMinutes || 0) * 60_000;
        if (endAt > current) continue;
        try {
          await stopBroadcast({ schedule, uid: schedule.userId, sessionId: schedule.sessionId });
          store.updateSchedule(schedule.id, { status: "completed", lastError: null });
          onEvent({ type: "schedule-completed", scheduleId: schedule.id });
        } catch (error) {
          store.updateSchedule(schedule.id, {
            lastError: error?.message || "Automated broadcast failed to stop.",
          });
          onEvent({ type: "schedule-stop-failed", scheduleId: schedule.id, error: error?.message });
        }
      }
    }
  };

  const start = () => {
    if (timer) return;
    timer = setInterval(() => {
      tick().catch((error) => onEvent({ type: "tick-error", error: error?.message }));
    }, tickMs);
    timer.unref?.();
  };

  const stop = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  return { tick, start, stop, isRunning: () => timer !== null };
};
