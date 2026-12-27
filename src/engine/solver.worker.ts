/// <reference lib="webworker" />
import { SG } from './index';
import type { ShopOpts, ShopState, SolveOpts, SolverState, SolverWorkerRequest, SolverWorkerResponse } from './types';

self.onmessage = (e: MessageEvent<SolverWorkerRequest>): void => {
  const { token, kind, state, opts } = e.data;
  try {
    const res =
      kind === 'shop'
        ? SG.shop(state as ShopState, opts as ShopOpts | undefined)
        : SG.solve(state as SolverState, opts as SolveOpts | undefined);
    const reply: SolverWorkerResponse = { token, kind, res };
    self.postMessage(reply);
  } catch (err) {
    const reply: SolverWorkerResponse = { token, kind, err: String(err) };
    self.postMessage(reply);
  }
};
