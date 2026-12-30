import { parentPort, workerData } from 'node:worker_threads';
import { json } from './model.mjs';
import { createService } from './service.mjs';

const service = createService(workerData.path,{test:workerData.test});
const jobs = [];
let running = false;
function safe(error) {
  const message = error?.message;
  if (/^[a-z][a-z_]{1,60}$/.test(message ?? '')) return message;
  return 'operation_failed';
}

async function next() {
  if (running || !jobs.length) return;
  const job = jobs.shift();
  if(job.shutdown){service.close();parentPort.close();return;}
  running = true;
  const cancelled = job.cancel == null ? () => false : () => Atomics.load(new Int32Array(job.cancel),0) === 1;
  const notify = detail => parentPort.postMessage({ id:job.id, progress:JSON.parse(json(detail)), command:job.command });
  try {
    const value = await service.invoke(job.command,job.input,{cancelled,notify});
    parentPort.postMessage({id:job.id, result:value == null ? value : JSON.parse(json(value))});
  } catch (error) {
    parentPort.postMessage({id:job.id,error:safe(error)});
  } finally {
    running = false;
    if (jobs.length) setImmediate(next);
  }
}

parentPort.on('message',job=>{ jobs.push(job); void next(); });
