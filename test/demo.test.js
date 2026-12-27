import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../src/server.js";
import { inProcess } from "../scripts/transport.js";

test("demo serves assets, streams a complete private delivery and answers support", async (t) => {
  const app = start({
    port: null,
    file: ":memory:",
    secret: "test",
    demoPace: 30,
  });
  t.after(app.close);
  const request = inProcess(app.server);
  const base = "http://test";
  for (const path of ["/", "/app.js", "/style.css"]) {
    const res = await request(base + path);
    assert.equal(res.status, 200);
    assert.ok((await res.text()).length > 100);
  }
  const res = await request(base + "/demo", { method: "POST", body: "{}" });
  assert.equal(res.status, 201);
  const { order, key } = await res.json();
  const path = base + "/demo/" + key;
  const stream = await request(path + "/track", {
    signal: AbortSignal.timeout(5000),
  });
  const updates = (await stream.text())
    .trim()
    .split("\n\n")
    .map((x) => JSON.parse(x.slice(6)));
  assert.deepEqual(
    [...new Set(updates.map((o) => o.status))],
    ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"],
  );
  assert.ok(updates.some((o) => o.rider_location && o.eta_seconds > 0));
  const support = await request(path + "/ask", {
    method: "POST",
    body: JSON.stringify({
      order_id: order.id,
      question: "Where is my order?",
    }),
  });
  assert.equal((await support.json()).order.status, "DELIVERED");
  assert.equal(app.db.get("SELECT count(*) n FROM orders").n, 0);
});
