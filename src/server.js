import { demos } from "./demo.js";
import { limiter } from "./limits.js";
import http from "node:http";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { store } from "./store.js";
import { allow, auth, check, id, point, token, verify } from "./common.js";
import { tick, accept } from "./dispatch.js";
import {
  create,
  authorize,
  find,
  transition,
  payment,
  snapshot,
} from "./orders.js";
import { tracking } from "./tracking.js";
import { support } from "./support.js";
import { docs, html } from "./docs.js";

function seed(db, b, key) {
  const near = point(b.near),
    capacity = b.rider_capacity ?? 2;
  check(Number.isInteger(capacity) && capacity >= 1 && capacity <= 20);
  return db.transaction(() => {
    const out = {};
    for (const role of ["rider", "restaurant", "customer"]) {
      const name = role + "s",
        n = b[name];
      check(Number.isInteger(n) && n >= 0 && n <= 1000);
      out[name] = Array.from({ length: n }, () => {
        const actor = { id: id(), role };
        const cap = role === "rider" ? capacity : null;
        db.run(
          "INSERT INTO actors VALUES(?,?,?,?,?,?)",
          actor.id,
          role,
          cap,
          near.lat,
          near.lng,
          cap ? Date.now() : null,
        );
        if (cap)
          db.run(
            "INSERT INTO geo SELECT rowid,lat,lat,lng,lng FROM actors WHERE id=?",
            actor.id,
          );
        return {
          id: actor.id,
          token: token(actor, key),
          ...(cap ? { capacity: cap } : {}),
        };
      });
    }
    return out;
  });
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= 65536, "Payload too large", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function parse(raw) {
  if (!raw.length) return {};
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    check(false, "Malformed JSON");
  }
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
export function start({
  file = "tomato.db",
  key = randomBytes(32),
  secret,
  evaluation = false,
  port = 3000,
  radius = 5,
  demo = true,
  demoPace = 1000,
  demoSnapshot,
} = {}) {
  if (!secret || !Number.isFinite(radius) || radius <= 0 || radius > 100)
    throw Error("Check WEBHOOK_SECRET and RADIUS_KM");
  const frontend = demo ? demos(start, demoPace, radius) : null;
  const db = store(file),
    live = tracking(db, demoSnapshot);
  const supportLimit = limiter(20, 60000),
    pingLimit = limiter(30, 10000);
  const worker = setInterval(() => {
    try {
      tick(db, Date.now(), radius);
    } catch (err) {
      console.error(err);
    }
  }, 100);
  const server = http.createServer(async (req, res) => {
    const send = (value, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const route = req.method + " " + req.url.split("?")[0];
      if (frontend && (await frontend.handle(route, req, res, send))) return;
      if (route === "GET /health") return send({ ok: true });
      if (route === "GET /docs" && req.headers.accept?.includes("text/html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(html);
      }
      if (["GET /docs", "GET /openapi.json"].includes(route)) return send(docs);
      const raw = req.method === "POST" ? await body(req) : Buffer.alloc(0);
      if (route === "POST /api/eval/actors") {
        check(evaluation, "Not found", 404);
        return send(seed(db, parse(raw), key));
      }
      if (route === "POST /api/payments/webhook") {
        verify(req.headers["x-signature"], raw, secret);
        const oid = payment(db, parse(raw));
        live.push(oid);
        return send({ received: true });
      }
      const actor = auth(req, key),
        b = parse(raw);
      if (route === "POST /api/orders") {
        const result = create(db, actor, b, req.headers["idempotency-key"]);
        return send(snapshot(db, result.key), result.status);
      }
      if (route === "POST /api/support/ask") {
        supportLimit(actor.id);
        const read = () => {
          authorize(find(db, b.order_id), actor);
          return snapshot(db, b.order_id);
        };
        check(typeof b.order_id === "string");
        authorize(find(db, b.order_id), actor);
        return send(await support(b.question ?? b.message, read));
      }
      const orderRoute =
        /^(GET|POST) \/api\/orders\/([^/]+)(\/status|\/track)?$/.exec(route);
      if (orderRoute) {
        const [, method, oid, action] = orderRoute;
        authorize(find(db, oid), actor);
        if (method === "GET" && action === "/track")
          return live.subscribe(oid, res);
        if (method === "GET" && !action) return send(snapshot(db, oid));
        if (method === "POST" && action === "/status") {
          transition(db, actor, oid, b.status);
          live.push(oid);
          return send(snapshot(db, oid));
        }
      }
      const riderRoute =
        /^(GET|POST) \/api\/riders\/([^/]+)\/(location|offers|offers\/([^/]+)\/accept)$/.exec(
          route,
        );
      if (riderRoute) {
        const [, method, rid, action, offer] = riderRoute;
        allow(actor.role === "rider" && actor.id === rid);
        if (method === "POST" && action === "location") {
          pingLimit(rid);
          const p = point(b),
            now = Date.now();
          db.run(
            "UPDATE actors SET lat=?,lng=?,seen=? WHERE id=?",
            p.lat,
            p.lng,
            now,
            rid,
          );
          live.ping(rid);
          return send({ ok: true, seen: now });
        }
        if (method === "GET" && action === "offers")
          return send({
            offers: db.all(
              "SELECT offer_id,order_id FROM offers WHERE rider_id=? AND state='pending' AND expires>?",
              rid,
              Date.now(),
            ),
          });
        if (method === "POST" && offer) {
          const oid = accept(db, rid, offer);
          live.push(oid);
          return send(snapshot(db, oid));
        }
      }
      check(false, "Not found", 404);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (!e.status) console.error(e);
      send(
        {
          error: {
            code: e.status || 500,
            message: e.status ? e.message : "Internal error",
          },
        },
        e.status || 500,
      );
    }
  });
  if (port !== null) server.listen(port);
  return {
    db,
    server,
    refresh: live.push,
    close() {
      clearInterval(worker);
      frontend?.close();
      live.close();
      server.close();
      db.close();
    },
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const env = process.env;
  if (!env.JWT_SECRET && env.EVAL_ENABLED !== "true")
    throw Error("Set JWT_SECRET");
  const app = start({
    file: env.DB_PATH,
    demo: env.DEMO_ENABLED !== "false",
    key: env.JWT_SECRET || undefined,
    secret: env.WEBHOOK_SECRET,
    evaluation: env.EVAL_ENABLED === "true",
    port: Number(env.PORT || 3000),
    radius: Number(env.RADIUS_KM || 5),
  });
  app.server.on("listening", () =>
    console.log("Tomato listening on", app.server.address().port),
  );
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, app.close);
}
