import { allow, check, id, point, string, distance } from "./common.js";
import { fresh } from "./dispatch.js";

export function find(db, key) {
  const o = db.get("SELECT * FROM orders WHERE id=?", key);
  check(o, "Unknown order", 404);
  return o;
}
export function authorize(o, a) {
  allow(a.role === "admin" || o[a.role + "_id"] === a.id);
}
export function create(db, a, b, key) {
  allow(a.role === "customer");
  string(key);
  const restaurant = string(b.restaurant_id);
  const delivery = point(
    b.delivery_location ?? b.dropoff ?? b.delivery_address,
  );
  check(
    Number.isSafeInteger(b.total) && b.total > 0,
    "Expected positive total in minor units",
  );
  const request = JSON.stringify([restaurant, b.total, delivery]);
  return db.transaction(() => {
    const existing = db.get(
      "SELECT id,request FROM orders WHERE customer_id=? AND idem=?",
      a.id,
      key,
    );
    if (existing) {
      check(
        existing.request === request,
        "Idempotency key reused with different order",
        409,
      );
      return { key: existing.id, status: 200 };
    }
    check(
      db.get(
        "SELECT 1 FROM actors WHERE id=? AND role='restaurant'",
        restaurant,
      ),
      "Unknown restaurant",
      404,
    );
    const order = id(),
      now = Date.now();
    db.run(
      `INSERT INTO orders(id,customer_id,restaurant_id,status,total,lat,lng,created,changed,idem,request)
      VALUES(?,?,?,'PLACED',?,?,?,?,?,?,?)`,
      order,
      a.id,
      restaurant,
      b.total,
      delivery.lat,
      delivery.lng,
      now,
      now,
      key,
      request,
    );
    return { key: order, status: 201 };
  });
}
export function payment(db, b) {
  check(b.type === "payment.succeeded" && Number.isSafeInteger(b.data?.amount));
  const event = string(b.id);
  return db.transaction(() => {
    const o = find(db, string(b.data.order_id));
    check(b.data.amount === o.total, "Incorrect amount", 422);
    check(
      !o.paid &&
        o.status === "PLACED" &&
        !db.get("SELECT 1 FROM payments WHERE id=?", event),
      "Duplicate or closed payment",
      409,
    );
    db.run("INSERT INTO payments VALUES(?,?)", event, o.id);
    db.run("UPDATE orders SET paid=1 WHERE id=?", o.id);
    return o.id;
  });
}
const transitions = {
  PLACED: "ACCEPTED",
  ACCEPTED: "READY",
  READY: "PICKED_UP",
  PICKED_UP: "DELIVERED",
};
export function transition(db, a, key, status) {
  check(
    [...Object.values(transitions), "CANCELLED"].includes(status),
    "Invalid status",
    422,
  );
  db.transaction(() => {
    const o = find(db, key);
    authorize(o, a);
    const admin = a.role === "admin";
    if (status === "CANCELLED") {
      allow(admin || a.role === "restaurant" || a.role === "customer");
      check(
        (a.role === "customer"
          ? ["PLACED"]
          : ["PLACED", "ACCEPTED", "READY"]
        ).includes(o.status),
        "Cancellation window closed",
        409,
      );
      db.run("DELETE FROM jobs WHERE order_id=?", key);
      db.run(
        "UPDATE offers SET state='cancelled' WHERE order_id=? AND state='pending'",
        key,
      );
    } else {
      const kitchen = ["ACCEPTED", "READY"].includes(status);
      allow(admin || a.role === (kitchen ? "restaurant" : "rider"));
      check(transitions[o.status] === status, "Illegal transition", 409);
      check(o.paid, "Payment required", 409);
      check(kitchen || o.rider_id, "Rider required", 409);
      if (status === "READY")
        db.run("INSERT INTO jobs VALUES(?,?)", key, Date.now());
    }
    db.run(
      "UPDATE orders SET status=?,changed=? WHERE id=?",
      status,
      Date.now(),
      key,
    );
  });
}
export function snapshot(db, key) {
  const { idem, request, lat, lng, created, changed, paid, ...o } = find(
    db,
    key,
  );
  const now = Date.now();
  const r =
    o.rider_id && ["READY", "PICKED_UP"].includes(o.status)
      ? db.get("SELECT lat,lng,seen FROM actors WHERE id=?", o.rider_id)
      : null;
  let eta = o.status === "DELIVERED" ? 0 : null;
  if (fresh(r, now)) {
    const pickup = db.get(
      "SELECT lat,lng FROM actors WHERE id=?",
      o.restaurant_id,
    );
    const km =
      o.status === "READY"
        ? distance(r, pickup) + distance(pickup, { lat, lng })
        : distance(r, { lat, lng });
    eta = Math.ceil(km * 180) + (o.status === "READY" ? 120 : 0);
  }
  return {
    ...o,
    paid: Boolean(paid),
    created_at: created,
    status_since: changed,
    delivery_location: { lat, lng },
    rider_location: r ? { ...r, online: fresh(r, now) } : null,
    eta_seconds: eta,
  };
}
