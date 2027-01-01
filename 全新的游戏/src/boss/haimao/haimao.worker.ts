import { initRapierWasm } from '../../services/physics/rapierWasm';
import { createHaimao } from '@haimao/simulation';
import type { Request } from '@haimao/contract';

// Worker 只处理一个调用，外部收到帧后才可投递下一份观测。无独立墙钟。
const channel = self as unknown as {
  onmessage: (event:MessageEvent<Request>) => void;
  postMessage(data:unknown, transfer?:Transferable[]):void;
};
let sim: ReturnType<typeof createHaimao> | undefined;
channel.onmessage = async ({data}) => {
  try {
    if (!sim) {
      await initRapierWasm();
      sim = createHaimao(data);
    }
    const frame = sim.advance(data);
    channel.postMessage(frame, [frame.pose.bones.buffer]);
  } catch (error) {
    channel.postMessage({error: String(error instanceof Error ? error.stack : error)});
  }
};
