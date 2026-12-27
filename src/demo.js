import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { client, near } from "../scripts/client.js";
import { inProcess } from "../scripts/transport.js";
import { check, id } from "./common.js";
import { limiter } from "./limits.js";

const files = new Map(
  [
    ["/", "text/html", "index.html"],
    ["/app.js", "text/javascript", "app.js"],
    ["/style.css", "text/css", "style.css"],
  ].map(([path, type, file]) => [
    path,
    { type, body: readFileSync(new URL("../public/" + file, import.meta.url)) },
  ]),
);

// Each demo drives a private instance of the real API. Its tokens and signing
// key cannot operate on the persistent evaluation database.
export function demos(start, pace = 1000) {
  const sessions = new Map();
  const limit = limiter(8, 60000);
  function remove(key) {
    const s = sessions.get(key);
    if (!s) return;
    sessions.delete(key);
    clearTimeout(s.expiry);
    s.controller.abort();
    s.app.close();
  }
  async function drive(s) {
    const { api, cook, rider, order, controller } = s;
    const pause = (n) =>
      wait(n * pace, undefined, { signal: controller.signal });
    await pause(1);
    await api.pay(order);
    await pause(2);
    await api.status(order, cook, "ACCEPTED");
    await pause(3);
    await api.ping(rider, { lat: near.lat - 0.003, lng: near.lng - 0.002 });
    await api.status(order, cook, "READY");
    let offer;
    for (let i = 0; i < 30 && !offer; i++) {
      await wait(120, undefined, { signal: controller.signal });
      [offer] = await api.offers(rider);
    }
    if (!offer) throw Error("No demo rider available");
    await api.accept(rider, offer);
    await pause(3);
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
    const file = files.get(route.slice(4));
    if (route.startsWith("GET ") && file) {
      res.writeHead(200, {
        "Content-Type": file.type + "; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        "Cache-Control": "no-cache",
      });
      res.end(file.body);
      return true;
    }
    if (route === "POST /demo") {
      limit(req.socket.remoteAddress);
      check(sessions.size < 64, "Demo busy. Try again in a few minutes.", 429);
      const key = id(),
        secret = randomBytes(32);
      const app = start({
        port: null,
        file: ":memory:",
        secret,
        evaluation: true,
        demo: false,
      });
      const api = client("http://demo", secret, inProcess(app.server));
      const s = {
        app,
        api,
        controller: new AbortController(),
        expiry: setTimeout(() => remove(key), 300000),
      };
      sessions.set(key, s);
      try {
        const {
          customers: [customer],
          restaurants: [cook],
          riders: [rider],
        } = await api.seed(1);
        const order = await api.place(customer, cook, id(), 34900);
        Object.assign(s, { customer, cook, rider, order });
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
    },
  };
}
