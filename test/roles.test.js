import test from "node:test";
import assert from "node:assert/strict";
import { start } from "../src/server.js";
import { inProcess } from "../scripts/transport.js";
import { sleep } from "../scripts/client.js";

test("clean visitor can sign in, switch roles, dispatch, deliver and revoke the session", async (t) => {
  const app = start({ secret: "test", port: null, file: ":memory:" });
  t.after(app.close);
  const send = inProcess(app.server);
  const base = "http://test";
  const page = await (await send(base + "/roles")).text();
  assert.match(page, /Test logins/);
  const script = page.match(/src="([^"]+\.js)"/)[1];
  assert.equal((await send(base + script)).status, 200);
  const login = async () =>
    (await (await send(base + "/demo/login", { method: "POST" })).json())
      .session;
  const session = await login();
  async function act(action, expected = 200, key = session) {
    const result = await send(base + "/demo/roles/" + action, {
      method: "POST",
      headers: { Authorization: "Bearer " + key },
    });
    const data = await result.json();
    assert.equal(result.status, expected, JSON.stringify(data));
    return data;
  }
  await act("state", 401, "unknown");
  await act("customer");
  const { order } = await act("place");
  assert.equal(order.status, "PLACED");
  await act("approve", 403);
  await act("restaurant");
  await act("approve", 409);
  await act("customer");
  assert.equal((await act("pay")).order.paid, true);
  await act("restaurant");
  await act("approve");
  await act("ready");
  await sleep(250);
  assert.equal((await act("admin")).offers[0].state, "pending");
  const rider = await act("rider");
  assert.ok(rider.offer && !rider.order);
  await act("accept");
  await act("pickup");
  for (let i = 0; i < 5; i++) await act("move");
  await act("deliver");
  const end = await act("customer");
  assert.equal(end.order.id, order.id);
  assert.equal(end.order.status, "DELIVERED");
  const other = await act("admin", 200, await login());
  assert.equal(other.hasOrder, false);
  assert.equal(app.db.get("SELECT COUNT(*) n FROM actors").n, 0);
  await act("logout");
  await act("state", 401);
});
