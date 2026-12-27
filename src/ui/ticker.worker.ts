/// <reference lib="webworker" />

let handle: ReturnType<typeof setInterval> | null = null;

function start(ms: number): void {
  if (handle != null) clearInterval(handle);
  handle = setInterval(() => {
    self.postMessage(0);
  }, ms);
}

self.onmessage = (e: MessageEvent<{ cmd?: 'start' | 'stop'; ms?: number } | number>) => {
  const data = e.data;
  if (typeof data === 'number') {
    start(data);
    return;
  }
  if (data && data.cmd === 'stop') {
    if (handle != null) {
      clearInterval(handle);
      handle = null;
    }
    return;
  }
  start((data && data.ms) || 700);
};

// Auto-start at 700ms so existing create/terminate patterns work immediately.
start(700);
