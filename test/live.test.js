import { inProcess } from "../scripts/transport.js";
import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../src/server.js";
import { tick } from "../src/dispatch.js";
import { client, near, sleep } from "../scripts/client.js";
import { token } from "../src/common.js";
async function setup(t) {
  const before = process.env;
  process.env = { ...before, AI_PROVIDER: "local" };
  t.after(() => {
    process.env = before;
  });
  const app = start({
    file: ":memory:",
    key: "test",
    secret: "secret",
    evaluation: true,
    port: process.env.TCP_TEST ? 0 : null,
  });
  t.after(app.close);
  const base = "http://127.0.0.1:" + (app.server.address()?.port ?? 0);
  const request = process.env.TCP_TEST ? fetch : inProcess(app.server);
  const api = client(base, "secret", request);
  const {
    riders,
    customers: [c, other],
    restaurants: [r],
  } = await api.seed(3, 2, 1);
  return { ...api, request, base, db: app.db, c, other, r, riders };
}
test("JWT, ownership, validation, concurrent idempotency, signed payment and legal transitions", async (t) => {
  const { call, c, r, other, status, pay, place, base, request } =
    await setup(t);
  assert.equal(
    Object.keys((await (await request(base + "/docs")).json()).paths).length,
    10,
  );
  const orders = await Promise.all(
    Array.from({ length: 16 }, () => place(c, r, "same")),
  );
  const o = orders[0],
    path = "orders/" + o.id;
  assert.equal(new Set(orders.map((x) => x.id)).size, 1);
  await assert.rejects(place(c, r, "same", 200), /409/);
  await call(path, other, undefined, {}, 403);
  await call(path, { token: c.token + "x" }, undefined, {}, 401);
  await call(path, { token: token({ id: "admin", role: "admin" }, "test") });
  await call("orders", c, {}, {}, 400);
  await status(o, c, "ACCEPTED", 403);
  await status(o, r, "ACCEPTED", 409);
  await pay(o, 401, "bad", undefined, "fake");
  await pay(o, 401, "old", 1);
  await pay({ ...o, total: 123 }, 422);
  await pay(o, 200, "evt");
  await pay(o, 409, "evt");
  await pay(await place(c, r), 409, "evt");
  await status(o, r, "READY", 409);
  await status(o, r, "ACCEPTED");
  await status(o, c, "CANCELLED", 409);
  await status(o, r, "CANCELLED");
  await status(o, r, "READY", 409);
});
test("parallel dispatch, duplicate accepts, capacity and cancellation", async (t) => {
  const { ready, c, r, riders, offers, accept, db, status } = await setup(t);
  const orders = await Promise.all(
    Array.from({ length: 12 }, () => ready(c, r)),
  );
  await sleep(300);
  const lists = await Promise.all(riders.map(offers));
  assert.deepEqual(
    lists.map((x) => x.length),
    [1, 1, 1],
  );
  assert.equal(new Set(lists.flat().map((f) => f.order_id)).size, 3);
  await Promise.all(
    riders.map(async (a, i) => {
      const outcomes = await Promise.all(
        Array.from({ length: 12 }, () => accept(a, lists[i][0], "race")),
      );
      assert.equal(outcomes.filter((x) => x === 200).length, 1);
      assert.equal(outcomes.filter((x) => x === 409).length, 11);
    }),
  );
  tick(db, Date.now() + 2000);
  assert.equal(
    db.get("SELECT count(*) n FROM orders WHERE rider_id IS NOT NULL").n,
    3,
  );
  assert.equal(
    db.get("SELECT count(*) n FROM offers WHERE state='pending'").n,
    0,
  );
  await Promise.all(orders.map((o) => status(o, r, "CANCELLED")));
  assert.equal(db.get("SELECT count(*) n FROM jobs").n, 0);
});
test("stale riders excluded, nearest selected, late acceptance rejected before retry", async (t) => {
  const {
    ready,
    c,
    r,
    riders: [a, b, d],
    ping,
    db,
    offers,
    accept,
    status,
  } = await setup(t);
  await ping(a, { ...near, lat: 19.08 });
  await ping(b, { ...near, lat: 19.081 });
  db.run("UPDATE actors SET seen=? WHERE id=?", Date.now() - 60000, d.id);
  const o = await ready(c, r);
  tick(db);
  const [first] = await offers(a);
  assert.equal(first.order_id, o.id);
  db.run("UPDATE offers SET expires=?", Date.now() - 1);
  db.run("UPDATE jobs SET due=0");
  await accept(a, first, 409);
  tick(db);
  const [next] = await offers(b);
  assert.equal(next.order_id, o.id);
  await status(o, r, "CANCELLED");
  await accept(b, next, 409);
});
test("SSE follows assignment, movement and delivery, support reads same order", async (t) => {
  const {
    base,
    request,
    ready,
    c,
    r,
    riders,
    offers,
    accept,
    status,
    call,
    ping,
    other,
    db,
  } = await setup(t);
  const o = await ready(c, r);
  const stream = await request(base + "/api/orders/" + o.id + "/track", {
    headers: { authorization: "Bearer " + c.token },
    signal: AbortSignal.timeout(5000),
  });
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  async function next() {
    while (!buffer.includes("\n\n")) {
      const { done, value } = await reader.read();
      assert.ok(!done);
      buffer += value;
    }
    const pos = buffer.indexOf("\n\n");
    const data = JSON.parse(buffer.slice(6, pos));
    buffer = buffer.slice(pos + 2);
    return data;
  }
  assert.equal((await next()).rider_id, null);
  tick(db);
  const rider = riders.find(
    (x) => x.id === db.get("SELECT rider_id FROM offers").rider_id,
  );
  await accept(rider, (await offers(rider))[0]);
  assert.equal((await next()).rider_id, rider.id);
  await status(o, rider, "PICKED_UP");
  const before = await next();
  await ping(rider, { ...near, lat: 19.088 });
  assert.ok((await next()).eta_seconds < before.eta_seconds);
  const ask = { order_id: o.id, question: "why is it late?" };
  await call("support/ask", other, ask, {}, 403);
  assert.equal((await call("support/ask", c, ask)).delay_reason, "IN_TRANSIT");
  await status(o, rider, "DELIVERED");
  assert.equal((await next()).status, "DELIVERED");
});
test("ping burst is rate limited per rider", async (t) => {
  const {
    riders: [a, b],
    ping,
  } = await setup(t);
  await Promise.all(Array.from({ length: 30 }, () => ping(a, near)));
  await assert.rejects(ping(a, near), /429/);
  await ping(b, near);
});
test("out of radius rider stays ineligible until a fresh nearby ping", async (t) => {
  const { riders, ready, c, r, ping, db, offers, accept, call } =
    await setup(t);
  for (const a of riders) await ping(a, { lat: 0, lng: 0 });
  const o = await ready(c, r);
  tick(db);
  assert.equal(db.get("SELECT count(*) n FROM offers").n, 0);
  const a = riders[0];
  await ping(a, near);
  tick(db, Date.now() + 1100);
  await accept(a, (await offers(a))[0]);
  db.run("UPDATE actors SET seen=? WHERE id=?", Date.now() - 60001, a.id);
  const result = await call("support/ask", c, {
    order_id: o.id,
    question: "where is my order?",
  });
  assert.equal(result.order.eta_seconds, null);
  assert.equal(result.delay_reason, "STALE_LOCATION");
  assert.equal(result.order.rider_location.online, false);
});
test("model tool call cannot override order identity or inject a status", async (t) => {
  const { call, c, r, place } = await setup(t);
  const o = await place(c, r);
  const original = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://")) return original(url, options);
    calls.push({ url, options });
    return Response.json({
      choices: [
        {
          message: {
            content: "DELIVERED",
            tool_calls: [
              {
                function: {
                  name: "explain_delay",
                  arguments: '{"order_id":"other"}',
                },
              },
            ],
          },
        },
      ],
    });
  });
  for (const [provider, host, key] of [
    ["gemini", "generativelanguage.googleapis.com", "google-test"],
    ["nemotron", "integrate.api.nvidia.com", "nvidia-test"],
  ]) {
    process.env.AI_PROVIDER = provider;
    process.env.GEMINI_API_KEY = "google-test";
    process.env.NVIDIA_API_KEY = "nvidia-test";
    const reply = await call("support/ask", c, {
      order_id: o.id,
      question: "what happened?",
    });
    const request = calls.at(-1);
    assert.equal(new URL(request.url).hostname, host);
    assert.equal(request.options.headers.Authorization, "Bearer " + key);
    assert.ok(!request.options.body.includes(o.id));
    assert.equal(reply.provider, provider);
    assert.equal(reply.tool, "explain_delay");
    assert.equal(reply.order.id, o.id);
    assert.match(reply.answer, /PLACED/);
    assert.doesNotMatch(reply.answer, /DELIVERED/);
  }
  assert.equal(calls.length, 2);
});
test("support falls back locally when the provider fails or returns an unknown tool", async (t) => {
  const { call, c, r, place } = await setup(t);
  const o = await place(c, r);
  process.env.AI_PROVIDER = "gemini";
  process.env.GEMINI_API_KEY = "mock";
  const original = globalThis.fetch;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!String(url).startsWith("https://")) return original(url, opts);
    if (++calls === 1) return new Response(null, { status: 429 });
    return Response.json({
      choices: [
        { message: { tool_calls: [{ function: { name: "change_order" } }] } },
      ],
    });
  });
  for (let i = 0; i < 2; i++) {
    const reply = await call("support/ask", c, {
      order_id: o.id,
      question: "Why is it late?",
    });
    assert.equal(reply.provider, "local");
    assert.equal(reply.tool, "explain_delay");
  }
  assert.equal(calls, 2);
});
