import assert from "node:assert/strict";
import { client, near, sleep } from "./client.js";
import { start } from "../src/server.js";
import { inProcess } from "./transport.js";

const secret = process.env.WEBHOOK_SECRET || "whsec_aiopen_r2_test";
const app = process.env.IN_PROCESS
  ? start({ file: ":memory:", port: null, evaluation: true, secret })
  : null;
const api = client(
  process.env.BASE_URL || "http://127.0.0.1:3000",
  secret,
  app ? inProcess(app.server) : fetch,
);
const count = Number(process.env.ORDERS || 200);
assert(Number.isInteger(count) && count > 0 && count <= 1000);
const startTime = Date.now();
try {
  const {
    riders,
    customers,
    restaurants: [restaurant],
  } = await api.seed(100, count);
  let step = 0;
  async function move() {
    await Promise.all(
      riders.map((r, i) =>
        api.ping(r, {
          lat: near.lat + 0.005 * Math.sin(i + step / 40),
          lng: near.lng + 0.005 * Math.cos(i + step / 40),
        }),
      ),
    );
    step++;
  }
  await move();
  const ids = new Set();
  for (let i = 0; i < count; i += 25) {
    const orders = await Promise.all(
      customers.slice(i, i + 25).map((c) => api.ready(c, restaurant)),
    );
    orders.forEach((o) => ids.add(o.id));
  }
  const claimed = new Set();
  let active = [],
    delivered = 0,
    lastMove = startTime,
    peak = 0;
  while (delivered < count) {
    assert(Date.now() - startTime < 120000, "Timed out waiting for dispatch");
    if (Date.now() - lastMove >= 5000) {
      await move();
      lastMove = Date.now();
    }
    const offers = await Promise.all(riders.map((r) => api.offers(r)));
    await Promise.all(
      offers.flatMap((list, i) =>
        list
          .filter((f) => ids.has(f.order_id))
          .map(async (f) => {
            const r = riders[i];
            const o = await api.accept(r, f);
            assert.equal(o.rider_id, r.id);
            assert(!claimed.has(o.id), "Duplicate assignment");
            claimed.add(o.id);
            active.push({ r, o, at: Date.now() });
            const load = active.filter((x) => x.r === r).length;
            assert(load <= r.capacity, "Over capacity");
            peak = Math.max(peak, load);
            await api.status(o, r, "PICKED_UP");
          }),
      ),
    );
    const now = Date.now();
    const done = active.filter((x) => now - x.at >= 5500);
    await Promise.all(done.map(({ o, r }) => api.status(o, r, "DELIVERED")));
    active = active.filter((x) => now - x.at < 5500);
    delivered += done.length;
    if (delivered < count) await sleep(400);
  }
  assert.equal(claimed.size, count);
  console.log({
    delivered,
    uniqueAssignments: claimed.size,
    peakLoad: peak,
    riders: riders.length,
    locationRounds: step,
    elapsedMs: Date.now() - startTime,
  });
} finally {
  app?.close();
}
