/// <reference lib="webworker" />

import { SGV } from './index';
import type { VisionWorkerRequest, VisionWorkerResponse } from './types';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent<VisionWorkerRequest>) => {
  const { id, img, screen, frame, calibration } = e.data;
  try {
    const res = SGV.read(img, screen, frame, calibration);
    const reply: VisionWorkerResponse = { id, res };
    ctx.postMessage(reply);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const reply: VisionWorkerResponse = {
      id,
      res: { kind: '', err: msg },
      err: msg,
    };
    ctx.postMessage(reply);
  }
};
