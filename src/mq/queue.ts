import { Queue as BaseQueue } from "./base-queue";
import { validateDispatchPayload } from "./dispatch-validation";
import type { QueueDriver, QueueOptions } from "./types";

export class Queue<T = unknown, R = unknown> extends BaseQueue<T, R> {
  constructor(name: string, options: QueueOptions = {}, driver?: QueueDriver) {
    super(name, options, driver, validateDispatchPayload);
  }
}
