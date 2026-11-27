import { EventEmitter } from 'node:events';

/** Bus de eventos por trabajo (alimenta los SSE). */
const bus = new EventEmitter();
bus.setMaxListeners(0);

export const publish = (id, type, data) => bus.emit(id, { type, data, at: Date.now() });
export const subscribe = (id, fn) => {
  bus.on(id, fn);
  return () => bus.off(id, fn);
};
