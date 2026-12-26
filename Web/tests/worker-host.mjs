// Run the unmodified browser worker on a real separate Node thread.
import { parentPort, workerData } from 'node:worker_threads';
globalThis.self = globalThis;
self.postMessage = (message, buffers) => parentPort.postMessage(message, buffers);
await import(workerData);
parentPort.on('message', data => self.onmessage({ data }));
