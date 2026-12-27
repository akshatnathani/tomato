import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
export const id = randomUUID;
export function check(ok, message = "Invalid input", status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
export function string(value) {
  check(typeof value === "string" && value.trim() && value.length <= 200);
  return value;
}
export function point(p) {
  check(
    Number.isFinite(p?.lat) &&
      Math.abs(p.lat) <= 90 &&
      Number.isFinite(p.lng) &&
      Math.abs(p.lng) <= 180,
    "Invalid coordinates",
  );
  return { lat: p.lat, lng: p.lng };
}
export function distance(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((a.lat - b.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) *
      Math.cos(b.lat * rad) *
      Math.sin(((a.lng - b.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}
export const seconds = () => Math.floor(Date.now() / 1000);
const mac = (key, data, encoding) =>
  createHmac("sha256", key).update(data).digest(encoding);
function equal(a, b) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
const encode = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const header = encode({ alg: "HS256", typ: "JWT" });
export function token(actor, key) {
  const data =
    header +
    "." +
    encode({ sub: actor.id, role: actor.role, exp: seconds() + 86400 });
  return data + "." + mac(key, data, "base64url");
}
export function auth(req, key) {
  const [h, p, s, ...rest] = (
    req.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1] || ""
  ).split(".");
  check(
    h === header &&
      p &&
      s &&
      !rest.length &&
      equal(mac(key, h + "." + p, "base64url"), s),
    "Invalid bearer token",
    401,
  );
  const { sub, role, exp } = JSON.parse(Buffer.from(p, "base64url"));
  check(exp > seconds(), "Expired token", 401);
  return { id: sub, role };
}
export function verify(signature, body, secret) {
  const [, t, s] = /^t=(\d+),\s*v1=([a-f0-9]{64})$/.exec(signature) || [];
  check(
    t &&
      Math.abs(seconds() - Number(t)) <= 300 &&
      equal(mac(secret, Buffer.concat([Buffer.from(t + "."), body]), "hex"), s),
    "Invalid webhook signature",
    401,
  );
}
export const allow = (ok) => check(ok, "Forbidden", 403);
