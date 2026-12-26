export const sleepMinutes = [15, 30, 60] as const;
type Choice = { minutes: (typeof sleepMinutes)[number] } | { chapters: number };
type Timer = { deadline: number } | { chapters: number };
type Snapshot = {
  timer: Timer | null;
  stopGeneration: boolean;
  stopFailed: boolean;
};

const idle: Snapshot = {
  timer: null,
  stopGeneration: false,
  stopFailed: false,
};
let state = idle;
const listeners = new Set<() => void>();
let timeout: ReturnType<typeof setTimeout> | undefined;
let expire: ((stopGeneration: boolean) => Promise<void>) | undefined;

export function sleepTimerSnapshot() {
  return state;
}

export function subscribeSleepTimer(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: Snapshot) {
  state = next;
  for (const listener of listeners) listener();
}

export function setSleepStopGeneration(stopGeneration: boolean) {
  publish({ ...state, stopGeneration });
}

export function cancelSleepTimer() {
  clearTimeout(timeout);
  publish(idle);
}

function finish() {
  const { stopGeneration } = state;
  cancelSleepTimer();
  void expire?.(stopGeneration).catch(() => {
    if (state === idle) publish({ ...idle, stopFailed: true });
  });
  return true;
}

// Desktop timers can be suspended while the computer sleeps. Recheck wall
// time after waking, even if the window never lost focus.
export function checkSleepDeadline() {
  clearTimeout(timeout);
  const { timer } = state;
  if (!timer || !("deadline" in timer) || !expire) return false;
  const left = timer.deadline - Date.now();
  if (left <= 0) return finish();
  timeout = setTimeout(checkSleepDeadline, Math.min(left, 1000));
  return false;
}

/** The provider owns expiry. Mounting or removing a toolbar only changes subscribers. */
export function connectSleepTimer(onExpire: NonNullable<typeof expire>) {
  expire = onExpire;
  checkSleepDeadline();
  return () => {
    if (expire !== onExpire) return;
    expire = undefined;
    clearTimeout(timeout);
  };
}

export function startSleepTimer(choice: Choice) {
  if (
    "chapters" in choice &&
    (!Number.isSafeInteger(choice.chapters) || choice.chapters < 1)
  )
    return;
  const timer =
    "minutes" in choice
      ? { deadline: Date.now() + choice.minutes * 60_000 }
      : { chapters: choice.chapters };
  publish({ ...state, timer, stopFailed: false });
  checkSleepDeadline();
}

/** Called once per natural chapter end, before either follow-up can be scheduled. */
export function sleepAtChapterEnd(): boolean {
  const { timer } = state;
  if (!timer) return false;
  if ("deadline" in timer) return checkSleepDeadline();
  if (timer.chapters === 1) return finish();
  publish({ ...state, timer: { chapters: timer.chapters - 1 } });
  return false;
}
