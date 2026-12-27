import { distance, id, check } from "./common.js";

export const fresh = (r, now) => r?.seen != null && r.seen > now - 60000;
const active = "status IN ('READY','PICKED_UP')";
function load(db, rider) {
  return db.get(
    `SELECT count(*) n FROM orders WHERE rider_id=? AND ${active}`,
    rider,
  ).n;
}
function nearest(db, p, now, radius) {
  // Conservative spherical bounding box, split at the antimeridian.
  const dy = ((radius / 6371) * 180) / Math.PI;
  const dx =
    Math.abs(p.lat) + dy >= 90
      ? 180
      : dy / Math.cos(((Math.abs(p.lat) + dy) * Math.PI) / 180);
  let best,
    min = radius;
  for (const center of [p.lng, p.lng - 360, p.lng + 360]) {
    if (center - dx > 180 || center + dx < -180) continue;
    const riders = db.all(
      `SELECT a.* FROM geo g CROSS JOIN actors a ON a.rowid=g.id
      WHERE g.minLat<=? AND g.maxLat>=? AND g.minLng<=? AND g.maxLng>=? AND a.seen>?
      AND NOT EXISTS(SELECT 1 FROM offers WHERE order_id=? AND rider_id=a.id AND expires>?)
      AND a.capacity > (SELECT count(*) FROM orders WHERE rider_id=a.id AND ${active})
        + (SELECT count(*) FROM offers WHERE rider_id=a.id AND state='pending' AND expires>?)`,
      p.lat + dy,
      p.lat - dy,
      center + dx,
      center - dx,
      now - 60000,
      p.order_id,
      now - 30000,
      now,
    );
    for (const r of riders) {
      const km = distance(p, r);
      if (km <= min) {
        best = r;
        min = km;
      }
    }
  }
  return best;
}

// Each tick owns the write lock from dequeue through capacity reservation.
export function tick(db, now = Date.now(), radius = 5) {
  if (!db.get("SELECT 1 FROM jobs WHERE due<=?", now)) return;
  db.transaction(() => {
    const jobs = db.all(
      `SELECT j.order_id,a.lat,a.lng FROM jobs j JOIN orders o ON o.id=j.order_id
      JOIN actors a ON a.id=o.restaurant_id WHERE due<=? ORDER BY due LIMIT 25`,
      now,
    );
    for (const job of jobs) {
      db.run(
        "UPDATE offers SET state='expired' WHERE order_id=? AND state='pending' AND expires<=?",
        job.order_id,
        now,
      );
      const rider = nearest(db, job, now, radius);
      if (rider)
        db.run(
          "INSERT INTO offers VALUES(?,?,?,?,'pending')",
          id(),
          job.order_id,
          rider.id,
          now + 30000,
        );
      db.run(
        "UPDATE jobs SET due=? WHERE order_id=?",
        now + (rider ? 30000 : 1000),
        job.order_id,
      );
    }
  });
}
export function accept(db, riderId, offerId) {
  return db.transaction(() => {
    const now = Date.now();
    const offer = db.get(
      "SELECT * FROM offers WHERE offer_id=? AND rider_id=?",
      offerId,
      riderId,
    );
    check(offer, "Unknown offer", 404);
    const rider = db.get("SELECT * FROM actors WHERE id=?", riderId);
    check(
      offer.state === "pending" && offer.expires > now,
      "Offer no longer active",
      409,
    );
    check(
      fresh(rider, now) && load(db, riderId) < rider.capacity,
      "Rider unavailable",
      409,
    );
    const result = db.run(
      "UPDATE orders SET rider_id=?,changed=? WHERE id=? AND status='READY' AND rider_id IS NULL",
      riderId,
      now,
      offer.order_id,
    );
    check(result.changes === 1, "Order unavailable", 409);
    db.run("UPDATE offers SET state='accepted' WHERE offer_id=?", offerId);
    db.run("DELETE FROM jobs WHERE order_id=?", offer.order_id);
    return offer.order_id;
  });
}
