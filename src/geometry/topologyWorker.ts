import { runTopologyOptimization, type TopoInput } from './topologyOpt';

export type TopoWorkerRequest = {
  id: number;
  input: TopoInput;
};

export type TopoWorkerResponse =
  | { id: number; type: 'progress'; iter: number; total: number; compliance: number }
  | { id: number; type: 'done'; data: ReturnType<typeof runTopologyOptimization> }
  | { id: number; type: 'error'; message: string };

self.onmessage = (ev: MessageEvent<TopoWorkerRequest>) => {
  const { id, input } = ev.data;
  try {
    const data = runTopologyOptimization(input, (iter, total, compliance) => {
      const msg: TopoWorkerResponse = { id, type: 'progress', iter, total, compliance };
      self.postMessage(msg);
    });
    const done: TopoWorkerResponse = { id, type: 'done', data };
    self.postMessage(done);
  } catch (err) {
    const errMsg: TopoWorkerResponse = {
      id,
      type: 'error',
      message: err instanceof Error ? err.message : 'Eroare necunoscută la analiza FEM.',
    };
    self.postMessage(errMsg);
  }
};
