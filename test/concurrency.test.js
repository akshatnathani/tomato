import test from "node:test";
import assert from "node:assert/strict";
import {
  Worker,
  isMainThread,
  workerData,
  parentPort,
} from "node:worker_threads";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { store } from "../src/store.js";
import { accept, tick } from "../src/dispatch.js";
import { start } from "../src/server.js";
import { client } from "../scripts/client.js";
import { inProcess } from "../scripts/transport.js";

if (!isMainThread) {
  const { file, gate, offer } = workerData;
  const db = store(file);
  Atomics.add(gate, 0, 1);
  Atomics.notify(gate, 0);
  Atomics.wait(gate, 1, 0);
  try {
    if (offer) accept(db, offer.rider_id, offer.offer_id);
    else tick(db);
    parentPort.postMessage(200);
  } catch (err) {
    if (err.status !== 409) throw err;
    parentPort.postMessage(409);
  } finally {
    db.close();
  }
} else {
  async function race(file, offer) {
    const gate = new Int32Array(new SharedArrayBuffer(8));
    const workers = Array.from(
      { length: 6 },
      () =>
        new Worker(new URL(import.meta.url), {
          workerData: { file, gate, offer },
        }),
    );
    const results = workers.map(
      (worker) =>
        new Promise((resolve, reject) => {
          worker.once("error", reject);
          worker.once("message", resolve);
        }),
    );
    try {
      while (Atomics.load(gate, 0) < workers.length) {
        const n = Atomics.load(gate, 0);
        if (n === workers.length) break;
        assert.notEqual(
          await Atomics.waitAsync(gate, 0, n, 5000).value,
          "timed-out",
        );
      }
      Atomics.store(gate, 1, 1);
      Atomics.notify(gate, 1);
      return await Promise.all(results);
    } finally {
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }
  test("durable queue survives restart and independent dispatchers serialize reservations and accepts", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tomato-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, "race.db");
    const app = start({ file, secret: "secret", evaluation: true, port: null });
    try {
      const api = client("http://test", "secret", inProcess(app.server));
      const {
        customers: [c],
        restaurants: [r],
      } = await api.seed(1, 1, 1);
      await Promise.all(Array.from({ length: 8 }, () => api.ready(c, r)));
    } finally {
      app.close();
    }
    await race(file);
    const db = store(file);
    try {
      const offers = db.all("SELECT * FROM offers WHERE state='pending'");
      assert.equal(offers.length, 1);
      assert.deepEqual(
        (await race(file, offers[0])).sort(),
        [200, 409, 409, 409, 409, 409],
      );
      assert.equal(
        db.get("SELECT count(*) n FROM orders WHERE rider_id IS NOT NULL").n,
        1,
      );
      assert.equal(db.get("SELECT count(*) n FROM jobs").n, 7);
    } finally {
      db.close();
    }
  });
}
