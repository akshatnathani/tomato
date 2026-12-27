import { snapshot } from "./orders.js";

export function tracking(db, enrich) {
  const channels = new Map();
  function push(key) {
    const clients = channels.get(key);
    if (!clients) return;
    const data = snapshot(db, key);
    if (enrich) data.dispatch = enrich(data);
    for (const res of clients) {
      if (res.writableNeedDrain) {
        res.destroy();
        continue;
      }
      res.write("data: " + JSON.stringify(data) + "\n\n");
      if (["DELIVERED", "CANCELLED"].includes(data.status)) res.end();
    }
  }
  const timer = setInterval(() => {
    for (const key of channels.keys()) push(key);
  }, 10000);
  return {
    push,
    ping(rider) {
      if (channels.size)
        for (const o of db.all(
          "SELECT id FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",
          rider,
        ))
          push(o.id);
    },
    subscribe(key, res) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      });
      if (!channels.has(key)) channels.set(key, new Set());
      const clients = channels.get(key);
      clients.add(res);
      res.on("close", () => {
        clients.delete(res);
        if (!clients.size) channels.delete(key);
      });
      push(key);
    },
    close() {
      clearInterval(timer);
      for (const clients of channels.values())
        for (const res of clients) res.end();
    },
  };
}
