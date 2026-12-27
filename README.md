# Tomato Live

Tomato Live dispatches paid orders to nearby riders and streams location, order status and ETA to customers. A single Node.js 24 process serves the API, background worker and browser demo. It uses SQLite with an R-tree spatial index and requires no npm dependencies.

[Architecture and failure handling](ARCHITECTURE.md) · [Run with Docker Compose](#docker-compose) · [API walkthrough](#exercise-the-contract) · [Run tests](#verification)

## Setup

Use Node.js 24 with the built-in SQLite R-tree extension. From the project root, run the following commands for a fresh local evaluation.

```sh
cp -n .env.example .env
npm start
```

Open [the tracker](http://localhost:3000/), [test logins](http://localhost:3000/roles) or [OpenAPI docs](http://localhost:3000/docs). No npm dependencies or AI subscription are required. The template enables isolated evaluation. Set a stable JWT_SECRET before hosting, as described in [Environment](#environment).

## Test logins

The home page works without signing in. Select **Test logins** at `/roles` for a manual walkthrough. Each button signs into a temporary test identity without a password. All four identities share one private scenario. Start with Customer and use the suggested action buttons to switch roles.

| Test account | Actions |
| --- | --- |
| Customer | Place the ₹349 sample order and confirm the simulated payment. Cancel while PLACED or switch back later to check progress. |
| Restaurant | Accept the paid order and mark it ready to enqueue dispatch. |
| Rider | Accept the offer within 30 seconds, pick up the order, advance five location updates and mark it delivered. |
| Admin | Inspect dispatch jobs and offers for this session. Cancel before pickup. |

**Sign out** deletes the scenario. It also expires after ten minutes or a process restart. A new browser session starts independently. These demo identities cannot access the main database. For direct API testing use the [actor endpoint](#exercise-the-contract) to obtain bearer tokens. For a main-database admin, run `node --env-file-if-exists=.env scripts/admin.js` privately with the server's persistent JWT_SECRET. Never publish the resulting token.

## Feature status

All seven mandatory features and both optional test tools below are implemented. The AI provider is configurable and tested with mocked responses. The simulator results are local and do not establish deployed throughput.


| Brief | Implementation | Where to look |
| --- | --- | --- |
| M1 | Four JWT roles, ownership checks, validation and consistent errors | [HTTP server](src/server.js), [authentication](src/common.js) |
| M2 | Legal transitions, cancellation rules and customer-scoped idempotency | [Orders](src/orders.js) |
| M3 | Spatial index, latest position and 60-second freshness cutoff | [Storage](src/store.js) |
| M4 | Queued nearest-rider dispatch, 30-second offers and capacity reservations | [Dispatch](src/dispatch.js) |
| M5 | Live order snapshots, rider position and recalculated ETA | [Tracking](src/tracking.js) |
| M6 | Signed webhook, replay protection and payment before acceptance | [Payment handling](src/orders.js) |
| M7 | Authorized tracking and delay tools, ops classification and optional model routing | [Support](src/support.js) |
| G1 | Concurrent dispatch and acceptance tests with independent database connections | [Race tests](test/concurrency.test.js) |
| G2 | Simulator with 200 orders and 100 moving riders by default | [Simulator](scripts/simulate.js) |

Model routing supports Google Gemini and NVIDIA Nemotron. See [support configuration](#support-configuration). Automated tests mock the provider. Local intent routing works without a key. The [rate limiter](src/limits.js) covers rider pings and support. Capacity allows multiple simultaneous orders per rider. Route batching and surge-aware ranking are outside the current implementation.

## Interactive delivery demo

Open the service root and select **Start delivery**. The illustrated Mumbai route follows an accelerated 31-second trip. The timeline, ETA and rider marker consume live order snapshots. The route is schematic and ETA represents simulated trip time. Ask a support question during delivery for an update.

Select **Dispatch** to compare three riders, see a pending offer reserve capacity and inspect the latest SSE snapshot. The demo retries checkout with the same key, attempts unauthorized and unpaid acceptance, replays the signed payment and races two requests for the same offer. The panel displays the actual outcomes. Select **Expire first offer** before starting to exercise the real 30-second deadline and see a second rider receive the order. Support displays the provider, tool and delay classification returned by the server.

Each run creates an isolated in-memory API instance. The server drives checkout, a signed payment, restaurant updates, dispatch, rider acceptance, movement and delivery. The browser receives a temporary session ID, never the webhook or JWT signing keys. Sessions expire after five minutes. Set DEMO_ENABLED=false to disable the UI and demo endpoints.

## Environment

Use [.env.example](.env.example) as the full evaluation template. Create a private .env file if you do not already have one. Generate JWT_SECRET once with `openssl rand -hex 32`. Keep the public test webhook secret and actor endpoint confined to evaluation. NODE_ENV is conventional metadata. EVAL_ENABLED controls actor creation independently. RADIUS_KM applies to both the demo and the main API.

`npm start` reads .env with host variables taking precedence. On a hosted deployment, enter the settings in the host's environment panel. An example file does not configure the service. Compose uses its named volume for the database, and PORT selects the external port.

## Docker Compose

```sh
export JWT_SECRET="$(openssl rand -hex 32)"
docker compose up --build -d --wait
```

Open [the delivery tracker](http://localhost:3000/) or [API docs](http://localhost:3000/docs). Keep the same JWT_SECRET for subsequent launches. Compose defaults to evaluation mode and persists the main SQLite database in the tomato-data volume. The PORT variable selects the host port. Run `docker compose down` to stop the stack.

## Render deployment

Connect the repository to Render as a [Blueprint](https://render.com/docs/blueprint-spec) using [render.yaml](render.yaml). It deploys the UI and API together. Verify the assigned HTTPS URL in a private window, run a demo, check /docs and /health, then share the root URL. Run `BASE_URL=https://YOUR-HOST npm run simulate` against a fresh deployment to exercise the public API.

The included blueprint uses [Render's free tier](https://render.com/docs/free). It can sleep and lose SQLite data on restart or spin-down. For durable evaluation, use a single always-on instance with a writable persistent disk mounted at /data and set DB_PATH=/data/tomato.db. Keep demo and evaluator deployments separate from real customer data.

## Run locally

```sh
npm run dev
# In a second shell
npm run simulate
```

Open [the API reference](http://localhost:3000/docs). Clients requesting JSON at that path get the OpenAPI document. The same document is available at `/openapi.json`. Health check at `/health`.

Development mode enables test actors, uses the specified mock webhook secret and generates an ephemeral JWT signing key unless you set JWT_SECRET. For stable tokens across restarts, set a persistent secret before starting the service. Run `node scripts/admin.js` with the same JWT_SECRET to mint a 24-hour admin token.

## Exercise the contract

Send JSON bodies and `Authorization: Bearer <token>` except when seeding actors or signing a webhook. All application errors have the shape `{"error":{"code":409,"message":"Payment required"}}`. IDs are strings. Timestamps in order and location responses are Unix milliseconds.

1. POST `/api/eval/actors` with `{"riders":2,"restaurants":1,"customers":1,"near":{"lat":19.076,"lng":72.8777},"rider_capacity":2}`. The response contains the three arrays of IDs and tokens plus rider capacities. All actors start at the supplied point. Riders start online. Counts range from 0 to 1000 per role, capacity from 1 to 20.
2. As a rider, POST `/api/riders/:id/location` with `{"lat":19.077,"lng":72.879}` every five seconds. Server receipt time determines freshness.
3. As a customer, POST `/api/orders` with a unique `Idempotency-Key` header and `{"restaurant_id":"<id>","total":500,"delivery_location":{"lat":19.09,"lng":72.88}}`. Total is a positive integer in minor currency units supplied by the caller for this mock checkout. The order starts PLACED. Matching retries by the same customer return the existing order, while changed order fields return 409.
4. POST `/api/payments/webhook` with `{"id":"evt-1","type":"payment.succeeded","data":{"order_id":"<id>","amount":500}}`. Set `X-Signature: t=<seconds>,v1=<hex>` with lowercase HMAC-SHA256 over the timestamp, a dot and the exact request bytes. See [the executable client](scripts/client.js) for signing. The server checks a five-minute clock window, amount and order state. A unique event ID and unique order payment prevent replay. Duplicates return 409. Payment sets paid to true and leaves acceptance to the restaurant.
5. As the restaurant, POST `/api/orders/:id/status` first with `{"status":"ACCEPTED"}`, then `{"status":"READY"}`. READY queues dispatch atomically.
6. Poll `GET /api/riders/:id/offers` as that rider. Each item in offers contains offer_id and order_id. POST `/api/riders/:id/offers/:offerId/accept` with an empty body. The response is the assigned order, still READY.
7. The assigned rider posts PICKED_UP then DELIVERED to the status endpoint. Customers can submit CANCELLED only while PLACED. Restaurants can cancel through READY. Admins may execute legal status changes, including cancellation before pickup. Both terminal states release capacity. No refunds are modeled.

The customer, owning restaurant, assigned rider and admin can read `GET /api/orders/:id`, track it or query support. Rider actions require the matching rider token.

### Tracking and support

```sh
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  "http://localhost:3000/api/orders/$ORDER_ID/track"
```

Each SSE message carries a full JSON order snapshot in the data field. The server sends the current snapshot immediately, pushes committed changes and location pings, refreshes every ten seconds and closes on delivery or cancellation. Reconnect for the latest snapshot. Use a streaming fetch client with the bearer header and disable proxy buffering.

ETA is in seconds. Before pickup the route runs from rider to restaurant to customer, with two minutes for handoff. After pickup it runs directly to the customer. The estimate assumes 20 km/h over great-circle segments and ignores traffic and other stops. Missing or stale rider positions give a null ETA. Delivery gives zero.

POST `/api/support/ask` with `{"order_id":"<id>","question":"Why is it late?"}` or ask “Where is my order?”. The response includes answer, tool, provider, delay_reason and order. With a provider configured, a model selects track_order or explain_delay from the question. The provider receives the question, routing instructions and tool definitions. The server does not attach the order record. The server authorizes the order before model invocation and reads it again inside the selected tool. It ignores generated arguments and prose. Without credentials or on provider failure, local intent rules select the tool. The ops classification reflects observable stages such as AWAITING_RIDER, LONG_PREPARATION (over 20 minutes) or STALE_LOCATION. It cannot establish a traffic delay or a missed promise without additional data.

## Support configuration

Copy [.env.example](.env.example) to an untracked .env file. Choose one provider and set its key. Both `npm run dev` and Docker Compose load .env. For hosted deployments, set the same values as service environment variables and keep keys in the host's secret settings. Restart the service after changes.

| AI_PROVIDER | Server-side key | Optional model override | Default model |
| --- | --- | --- | --- |
| gemini | GEMINI_API_KEY | GEMINI_MODEL | [gemini-3.5-flash-lite](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite) |
| nemotron | NVIDIA_API_KEY | NVIDIA_MODEL | [nvidia/nemotron-3-super-120b-a12b](https://docs.api.nvidia.com/nim/reference/nvidia-nemotron-3-super-120b-a12b-infer) |
| local | None | None | Built-in intent rules |

With AI_PROVIDER unset, a Gemini key takes priority over an NVIDIA key. Without either key, routing stays local. The support response's `provider` field identifies which route actually ran. A missing selected key, timeout after five seconds, failed request or unsupported tool results in `local`. The service never sends a failed question to another model provider.

## Dispatch and operating limits

See [ARCHITECTURE.md](ARCHITECTURE.md) for the queue lifecycle, concurrency guarantees, timeout behavior, spatial queries, rate limits and scaling tradeoffs.

## Verification

```sh
TEST_TIMEOUT_DEMO=1 node test/demo.test.js  # include the real 30-second timeout
npm test                           # HTTP over paired streams plus disk-backed worker races
TCP_TEST=1 npm test                # use loopback TCP for API tests
IN_PROCESS=1 ORDERS=300 npm run simulate
BASE_URL=http://localhost:3000 ORDERS=200 npm run simulate
```

The simulator uses 100 moving riders, polls offers, tracks capacity, checks for duplicate assignments and completes deliveries. Run against a fresh isolated evaluation database since existing online riders may receive offers. The default is 200 orders. The paired-stream mode uses an in-memory database. It measures correctness under a synthetic workload and excludes network and disk latency. CI runs TCP tests and the container simulation.

## Evaluation deployment

```sh
export JWT_SECRET="$(openssl rand -hex 32)"  # save securely and reuse across restarts
docker build -t tomato-live .
docker run -d --name tomato-live --restart unless-stopped \
  -p 3000:3000 -v tomato-data:/data \
  -e JWT_SECRET -e EVAL_ENABLED=true -e WEBHOOK_SECRET=whsec_aiopen_r2_test \
  tomato-live
```

Set PORT for another listening port, DB_PATH for another database path, and the selected AI provider variables for model routing. Use HTTPS at the ingress. The public test secret and unauthenticated actor factory are for isolated evaluation only. Outside evaluation, disable EVAL_ENABLED, replace the secret and provision identities separately. Disable DEMO_ENABLED outside the demo deployment. Test identities and the admin CLI serve evaluation workflows. It does not include customer registration or a production payment provider.

## AI usage log

| Area | AI assistance | Verification and limits |
| --- | --- | --- |
| Architecture and implementation | OpenAI Codex assisted with the Node.js API, SQLite transactions, spatial queries, dispatch queue, payment verification and SSE tracking. | Integration tests cover state transitions, replay, capacity, concurrent acceptance and stream delivery. |
| UI and test access | Codex implemented the SVG tracker, automated demo, isolated role walkthrough and reviewer documentation. | HTTP integration tests exercise the demo and test-account flows. A deployed private-window check is still needed. |
| Tests and deployment | Codex wrote the simulator, worker races, Docker configuration and CI workflow. | Paired-stream simulations omit production network latency. Docker Compose configuration was validated locally. |
| Runtime support | Gemini or NVIDIA Nemotron can select `track_order` or `explain_delay`. Only the question, routing instructions and tool definitions go to the model. | Authorization and order reads stay on the server. The server ignores generated status text and arguments. Without a working provider it uses local rules and reports `provider: local`. |

No model decides payments, rider assignment, capacity, order state or ETA. Avoid putting personal information or secrets in support questions.
