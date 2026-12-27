import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../src/server.js";
import { inProcess } from "../scripts/transport.js";

test("demo serves assets, streams a complete private delivery and answers support", async (t) => {
  const app = start({
    port: null,
    file: ":memory:",
    secret: "test",
    radius: 1.25,
    demoPace: 30,
  });
  t.after(app.close);
  const request = inProcess(app.server);
  const base = "http://test";
  const page = await request(base + "/");
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  for (const [name, ext] of [
    ["app", "js"],
    ["style", "css"],
  ]) {
    const path = html.match(
      new RegExp("/" + name + "[.][a-f0-9]{16}[.]" + ext),
    )?.[0];
    assert.ok(path, "Missing versioned " + name);
    const asset = await request(base + path);
    assert.equal(asset.status, 200);
    const source = await asset.text();
    assert.equal(
      source,
      await (await request(base + "/" + name + "." + ext)).text(),
    );
    if (ext === "js") {
      for (const [, id] of source.matchAll(/(?:el|result)\(\s*"([\w-]+)"/g)) {
        assert.ok(html.includes('id="' + id + '"'), "Missing element " + id);
      }
    }
  }
  const preview = await (await request(base + "/demo/preview")).json();
  assert.equal(preview.radius, 1.25);
  assert.equal(preview.riders.length, 3);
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
  const pending = updates.find((o) => o.dispatch.offer === "pending").dispatch;
  assert.equal(pending.radius, 1.25);
  assert.deepEqual(
    pending.riders.map((r) => r.meters),
    preview.riders.map((r) => r.meters),
  );
  assert.equal(pending.queued, true);
  const nearest = pending.riders.find((r) => r.selected);
  assert.equal(
    nearest.meters,
    Math.min(...pending.riders.map((r) => r.meters)),
  );
  assert.equal(nearest.reserved, 1);
  assert.equal(nearest.used, 0);
  assert.equal(
    updates
      .find((o) => o.status === "PICKED_UP")
      .dispatch.riders.find((r) => r.selected).used,
    1,
  );
  const final = updates.at(-1).dispatch;
  assert.equal(final.queued, false);
  assert.ok(final.riders.every((r) => r.used === 0 && r.reserved === 0));
  assert.deepEqual(final.checks, {
    uniqueOrders: 1,
    role: 403,
    unpaid: 409,
    replay: 409,
    accepts: [200, 409],
  });
  assert.doesNotMatch(JSON.stringify(updates), /token|secret|api_key|bearer/i);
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

test(
  "first offer expires and another rider delivers",
  { skip: !process.env.TEST_TIMEOUT_DEMO },
  async (t) => {
    const app = start({
      port: null,
      file: ":memory:",
      secret: "test",
      demoPace: 30,
      radius: 0.2,
    });
    t.after(app.close);
    const send = inProcess(app.server);
    const { key } = await (
      await send("http://test/demo/timeout", { method: "POST" })
    ).json();
    const res = await send("http://test/demo/" + key + "/track", {
      signal: AbortSignal.timeout(39000),
    });
    const frames = (await res.text())
      .trim()
      .split("\n\n")
      .map((f) => JSON.parse(f.slice(6)));
    const end = frames.at(-1);
    assert.equal(end.status, "DELIVERED");
    assert.equal(end.dispatch.checks.late, 409);
    assert.equal(end.dispatch.riders[1].expired, true);
    assert.equal(end.dispatch.riders[0].selected, true);
  },
);
