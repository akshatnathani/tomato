import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { client, near } from "../scripts/client.js";
import { inProcess } from "../scripts/transport.js";
import { check, id, distance } from "./common.js";
import { newScenario } from "./roles.js";
import { limiter } from "./limits.js";

const files = new Map(
  [
    ["/", "text/html", "index.html"],
    ["/roles", "text/html", "roles.html"],
    ["/roles.js", "text/javascript", "roles.js"],
    ["/app.js", "text/javascript", "app.js"],
    ["/style.css", "text/css", "style.css"],
  ].map(([path, type, file]) => [
    path,
    { type, body: readFileSync(new URL("../public/" + file, import.meta.url)) },
  ]),
);

// Link the HTML to this release's script and stylesheet, even behind a cache.

for (const path of ["/style.css", "/app.js", "/roles.js"]) {
  const asset = files.get(path);
  const hash = createHash("sha256")
    .update(asset.body)
    .digest("hex")
    .slice(0, 16);
  const versioned = path.replace(".", "." + hash + ".");
  files.set(versioned, asset);
  for (const page of [files.get("/"), files.get("/roles")])
    page.body = Buffer.from(
      page.body.toString().replace('"' + path + '"', '"' + versioned + '"'),
    );
}

// Each demo drives a private instance of the real API. Its tokens and signing
// key cannot operate on the persistent evaluation database.
export function demos(start, pace = 1000, radius = 5) {
  // Keep the closest candidate inside even a small configured radius.
  const positions = [1.7, 1, 4.2].map((factor) => {
    const scale = factor * Math.min(1, radius / 0.85);
    return {
      lat: near.lat - 0.003 * scale,
      lng: near.lng - 0.002 * scale,
    };
  });
  const meters = positions.map((p) => Math.round(1000 * distance(near, p)));
  const sessions = new Map();
  const scenarios = new Map();
  let opening = 0;
  function logout(key) {
    const s = scenarios.get(key);
    if (!s) return;
    scenarios.delete(key);
    clearTimeout(s.expiry);
    s.close();
  }
  const limit = limiter(8, 60000);
  function remove(key) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    clearTimeout(s.expiry);
    s.controller.abort();
    s.app.close();
  }
  // Expose only demo metrics. Never serialize the actor records or signing keys.
  function inspect(s, order) {
    const db = s.app.db;
    const offer = db.get(
      "SELECT state, rider_id, expires FROM offers WHERE order_id=? ORDER BY expires DESC LIMIT 1",
      order.id,
    );
    return {
      radius,
      timeout: s.timeout,
      queued: !!db.get("SELECT 1 FROM jobs WHERE order_id=?", order.id),
      offer: offer?.state ?? null,
      expires: offer?.expires ?? null,
      riders: s.riders.map((r, i) => ({
        label: "Rider " + (i + 1),
        meters: s.meters[i],
        selected: r.id === offer?.rider_id,
        expired: !!db.get(
          "SELECT 1 FROM offers WHERE rider_id=? AND state='expired'",
          r.id,
        ),
        capacity: r.capacity,
        used: db.get(
          "SELECT count(*) n FROM orders WHERE rider_id=? AND status IN ('READY','PICKED_UP')",
          r.id,
        ).n,
        reserved: db.get(
          "SELECT count(*) n FROM offers WHERE rider_id=? AND state='pending' AND expires>?",
          r.id,
          Date.now(),
        ).n,
      })),
      checks: s.checks,
    };
  }
  async function drive(s) {
    const { api, cook, riders, order, controller, checks } = s;
    const pause = (n) =>
      wait(n * pace, undefined, { signal: controller.signal });
    await pause(1);
    const event = id(),
      timestamp = Math.floor(Date.now() / 1000);
    await api.pay(order, 200, event, timestamp);
    checks.replay = await api.pay(order, "race", event, timestamp);
    s.app.refresh(order.id);
    await pause(2);
    await api.status(order, cook, "ACCEPTED");
    await pause(3);
    await api.status(order, cook, "READY");
    async function nextOffer() {
      let offer, rider;
      for (let i = 0; i < 30 && !offer; i++) {
        await wait(120, undefined, { signal: controller.signal });
        for (const candidate of riders) {
          [offer] = await api.offers(candidate);
          if (offer) {
            rider = candidate;
            break;
          }
        }
      }
      if (!offer) throw Error("No demo rider available");
      return { offer, rider };
    }
    let { offer, rider } = await nextOffer();
    s.app.refresh(order.id);
    if (s.timeout) {
      const { expires } = s.app.db.get(
        "SELECT expires FROM offers WHERE offer_id=?",
        offer.offer_id,
      );
      await wait(Math.max(0, expires - Date.now() + 10), undefined, {
        signal: controller.signal,
      });
      checks.late = await api.accept(rider, offer, "race");
      ({ offer, rider } = await nextOffer());
      s.app.refresh(order.id);
    }
    await pause(2);
    checks.accepts = (
      await Promise.all([
        api.accept(rider, offer, "race"),
        api.accept(rider, offer, "race"),
      ])
    ).sort();
    s.app.refresh(order.id);
    await pause(1);
    await api.ping(rider, near);
    await pause(1);
    await api.status(order, rider, "PICKED_UP");
    for (let i = 1; i <= 10; i++) {
      await pause(2);
      await api.ping(rider, {
        lat: near.lat + (0.014 * i) / 10,
        lng: near.lng + (0.0023 * i) / 10,
      });
    }
    await pause(1);
    await api.status(order, rider, "DELIVERED");
  }
  async function handle(route, req, res, send) {
    if (route === "POST /demo/login") {
      limit(req.socket.remoteAddress);
      check(scenarios.size + opening < 32, "All test sessions are in use", 429);
      const key = id();
      let s;
      opening++;
      try {
        s = await newScenario(start, radius);
      } finally {
        opening--;
      }
      s.expiry = setTimeout(() => logout(key), 600000);
      scenarios.set(key, s);
      res.setHeader("Cache-Control", "no-store");
      send({ session: key }, 201);
      return true;
    }
    const control = /^POST \/demo\/roles\/([a-z]+)$/.exec(route);
    if (control) {
      const key = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
      const s = scenarios.get(key);
      check(s, "Test session expired. Sign in again.", 401);
      res.setHeader("Cache-Control", "no-store");
      check(!s.busy, "Another action is in progress", 409);
      if (control[1] === "logout") {
        logout(key);
        send({ ok: true });
        return true;
      }
      s.busy = true;
      try {
        send(await s.act(control[1]));
      } finally {
        s.busy = false;
      }
      return true;
    }
    if (route === "GET /demo/preview") {
      res.setHeader("Cache-Control", "no-store");
      send({
        radius,
        riders: meters.map((meters, i) => ({
          label: "Rider " + (i + 1),
          meters,
          capacity: 2,
          used: 0,
          reserved: 0,
        })),
      });
      return true;
    }
    const file = files.get(route.slice(4));
    if (route.startsWith("GET ") && file) {
      res.writeHead(200, {
        "Content-Type": file.type + "; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        "Cache-Control": "no-store",
      });
      res.end(file.body);
      return true;
    }
    if (route === "POST /demo" || route === "POST /demo/timeout") {
      limit(req.socket.remoteAddress);
      check(sessions.size < 64, "Demo busy. Try again in a few minutes.", 429);
      const key = id(),
        secret = randomBytes(32);
      const s = { checks: {}, timeout: route === "POST /demo/timeout" };
      const app = start({
        radius,
        demoSnapshot: (order) => inspect(s, order),
        port: null,
        file: ":memory:",
        secret,
        evaluation: true,
        demo: false,
      });
      const api = client("http://demo", secret, inProcess(app.server));
      Object.assign(s, {
        app,
        api,
        controller: new AbortController(),
        expiry: setTimeout(() => remove(key), 300000),
      });
      sessions.set(key, s);
      try {
        const {
          customers: [customer],
          restaurants: [cook],
          riders,
        } = await api.seed(3);
        await Promise.all(riders.map((r, i) => api.ping(r, positions[i])));
        const checkout = id();
        const [order, retry] = await Promise.all([
          api.place(customer, cook, checkout, 34900),
          api.place(customer, cook, checkout, 34900),
        ]);
        s.checks.uniqueOrders = new Set([order.id, retry.id]).size;
        s.checks.role = await api.status(order, customer, "ACCEPTED", "race");
        s.checks.unpaid = await api.status(order, cook, "ACCEPTED", "race");
        Object.assign(s, {
          customer,
          cook,
          riders,
          order,
          meters,
        });
        drive(s).catch((e) => {
          if (!s.controller.signal.aborted) {
            console.error(e);
            remove(key);
          }
        });
        send({ key, order }, 201);
      } catch (e) {
        remove(key);
        throw e;
      }
      return true;
    }
    const match = /^(GET|POST) \/demo\/([\da-f-]+)\/(track|ask)$/.exec(route);
    if (!match) return false;
    const [, method, key, action] = match;
    const s = sessions.get(key);
    check(s?.order, "Demo expired. Start a new delivery.", 404);
    check((action === "track") === (method === "GET"), "Invalid method", 405);
    req.headers.authorization = "Bearer " + s.customer.token;
    req.url =
      action === "track"
        ? "/api/orders/" + s.order.id + "/track"
        : "/api/support/ask";
    s.app.server.emit("request", req, res);
    return true;
  }
  return {
    handle,
    close() {
      for (const key of sessions.keys()) remove(key);
      for (const key of scenarios.keys()) logout(key);
    },
  };
}
