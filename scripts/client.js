import { createHmac, randomUUID } from "node:crypto";
export const near = { lat: 19.076, lng: 72.8777 };
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function client(base, secret, request = fetch) {
  async function call(path, actor, data, headers = {}, expected) {
    const res = await request(base + "/api/" + path, {
      method: data === undefined ? "GET" : "POST",
      headers: {
        "content-type": "application/json",
        ...(actor ? { authorization: "Bearer " + actor.token } : {}),
        ...headers,
      },
      body: typeof data === "string" ? data : JSON.stringify(data),
    });
    const result = await res.json();
    if (expected === "race") return res.status;
    if (expected ? res.status !== expected : !res.ok)
      throw Object.assign(
        Error(res.status + " " + (result.error?.message || "Request failed")),
        { status: res.status },
      );
    return result;
  }
  const seed = (riders, customers = 1, capacity = 2) =>
    call("eval/actors", null, {
      riders,
      customers,
      restaurants: 1,
      near,
      rider_capacity: capacity,
    });
  const place = (c, r, k = randomUUID(), total = 500) =>
    call(
      "orders",
      c,
      {
        restaurant_id: r.id,
        total,
        delivery_location: { lat: 19.09, lng: 72.88 },
      },
      { "Idempotency-Key": k },
    );
  const status = (o, a, status, expected) =>
    call("orders/" + o.id + "/status", a, { status }, {}, expected);
  function pay(
    o,
    expected,
    event = randomUUID(),
    t = Math.floor(Date.now() / 1000),
    key = secret,
  ) {
    const raw = JSON.stringify(
      {
        id: event,
        type: "payment.succeeded",
        data: { order_id: o.id, amount: o.total },
      },
      null,
      2,
    );
    const sig = createHmac("sha256", key)
      .update(t + "." + raw)
      .digest("hex");
    return call(
      "payments/webhook",
      null,
      raw,
      { "X-Signature": "t=" + t + ",v1=" + sig },
      expected,
    );
  }
  async function ready(c, r) {
    const o = await place(c, r);
    await pay(o);
    await status(o, r, "ACCEPTED");
    return status(o, r, "READY");
  }
  const ping = (r, p) => call("riders/" + r.id + "/location", r, p);
  const offers = async (r) =>
    (await call("riders/" + r.id + "/offers", r)).offers;
  const accept = (r, f, expected) =>
    call(
      "riders/" + r.id + "/offers/" + f.offer_id + "/accept",
      r,
      {},
      {},
      expected,
    );
  return { call, seed, place, status, pay, ready, ping, offers, accept };
}
