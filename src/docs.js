const str = { type: "string" },
  int = { type: "integer" },
  num = { type: "number" };
const object = (properties) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
});
const array = (items) => ({ type: "array", items });
const location = object({
  lat: { ...num, minimum: -90, maximum: 90 },
  lng: { ...num, minimum: -180, maximum: 180 },
});
const order = object({
  id: str,
  status: str,
  total: int,
  paid: { type: "boolean" },
  customer_id: str,
  restaurant_id: str,
  rider_id: { ...str, nullable: true },
  delivery_location: location,
  eta_seconds: { ...int, nullable: true },
  rider_location: {
    ...object({
      ...location.properties,
      seen: int,
      online: { type: "boolean" },
    }),
    nullable: true,
  },
  created_at: int,
  status_since: int,
});
const person = { id: str, token: str };
const paths = {};
function route(
  path,
  summary,
  body,
  response,
  header,
  publicRoute = false,
  stream = false,
) {
  const parameters = [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: "path",
    required: true,
    schema: str,
  }));
  if (header)
    parameters.push({
      name: header,
      in: "header",
      required: true,
      schema: str,
    });
  const success = {
    description: "Success",
    content: {
      [stream ? "text/event-stream" : "application/json"]: { schema: response },
    },
  };
  paths["/api/" + path] = {
    [body ? "post" : "get"]: {
      summary,
      parameters,
      security: publicRoute ? [] : [{ jwt: [] }],
      ...(body && body !== true
        ? {
            requestBody: {
              required: true,
              content: { "application/json": { schema: object(body) } },
            },
          }
        : {}),
      responses: {
        200: success,
        ...(path === "orders" ? { 201: success } : {}),
        default: {
          description: "Error",
          content: {
            "application/json": {
              schema: object({ error: object({ code: int, message: str }) }),
            },
          },
        },
      },
    },
  };
}
route(
  "eval/actors",
  "Seed test actors when enabled",
  {
    riders: int,
    restaurants: int,
    customers: int,
    near: location,
    rider_capacity: int,
  },
  object({
    riders: array(object({ ...person, capacity: int })),
    restaurants: array(object(person)),
    customers: array(object(person)),
  }),
  null,
  true,
);
route(
  "orders",
  "Customer creates an order in minor currency units",
  { restaurant_id: str, total: int, delivery_location: location },
  order,
  "Idempotency-Key",
);
route("orders/{id}", "Read an authorized order", null, order);
route(
  "orders/{id}/status",
  "Restaurant, rider, customer or admin updates status",
  {
    status: {
      enum: ["ACCEPTED", "READY", "PICKED_UP", "DELIVERED", "CANCELLED"],
      type: "string",
    },
  },
  order,
);
route(
  "orders/{id}/track",
  "Subscribe to order snapshots",
  null,
  order,
  null,
  false,
  true,
);
route(
  "riders/{id}/location",
  "Rider reports current coordinates",
  location.properties,
  object({ ok: { type: "boolean" }, seen: int }),
);
route(
  "riders/{id}/offers",
  "List own pending offers",
  null,
  object({ offers: array(object({ offer_id: str, order_id: str })) }),
);
route(
  "riders/{id}/offers/{offerId}/accept",
  "Rider claims an offer",
  true,
  order,
);
route(
  "payments/webhook",
  "Confirm payment using signed raw body",
  {
    id: str,
    type: { type: "string", enum: ["payment.succeeded"] },
    data: object({ order_id: str, amount: int }),
  },
  object({ received: { type: "boolean" } }),
  "X-Signature",
  true,
);
route(
  "support/ask",
  "Ask about order progress or delays",
  { order_id: str, question: str },
  object({ answer: str, tool: str, provider: str, delay_reason: str, order }),
);
export const docs = {
  openapi: "3.0.3",
  info: { title: "Tomato Live", version: "1.0.0" },
  paths,
  components: {
    securitySchemes: {
      jwt: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
  },
};
export const html =
  `<!doctype html><title>Tomato Live API</title><style>body{font:16px system-ui;margin:4% auto;width:90%;max-width:900px}summary{cursor:pointer;padding:14px 0;color:#a32c17}details{border-bottom:1px solid #ddd}pre{overflow:auto;background:#faf7f5;padding:12px}</style>
<h1>Tomato Live API</h1><a href="/openapi.json">OpenAPI 3.0 JSON</a><p>Use Authorization: Bearer &lt;token&gt; on authenticated requests.</p>` +
  Object.entries(paths)
    .map(([path, ops]) => {
      const [method, op] = Object.entries(ops)[0];
      return (
        "<details><summary><b>" +
        method.toUpperCase() +
        " " +
        path +
        "</b> · " +
        op.summary +
        "</summary><pre>" +
        JSON.stringify(op, null, 2) +
        "</pre></details>"
      );
    })
    .join("");
