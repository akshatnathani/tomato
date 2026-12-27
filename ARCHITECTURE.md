# Tomato Live architecture

Tomato Live runs one Node.js process per deployment. The HTTP handlers and the dispatch worker share a SQLite database. An order can become READY before a rider is available. The transaction that changes the status also creates the dispatch job, so a restart between the HTTP response and the first dispatch attempt cannot lose the work if the database persists.

## Request and event flow

```mermaid
flowchart LR
    Clients[Customer, restaurant, rider, admin] --> API[HTTP API and JWT checks]
    Provider[Payment provider] --> Verify[Raw body HMAC verification]
    Verify --> Orders[Order service]
    API --> Orders
    Orders --> DB[(SQLite WAL)]
    API --> Location[Location ingestion]
    Location --> DB
    Worker[Dispatch worker] -->|Read due jobs and reserve offers| DB
    API -->|Poll offers and accept| DB
    DB -->|Order snapshots| SSE[SSE gateway]
    SSE --> Clients
    API --> Support[Support tools]
    Support -->|Authorized reads| DB
```

[server.js](src/server.js) routes requests and notifies the tracking gateway after writes commit. [store.js](src/store.js) owns schema creation, prepared statement reuse and synchronous transactions. The subscriber registry and token buckets live in memory. The main database stores actors, orders, payment events, dispatch jobs, offers and the rider index.

The [browser demo](src/demo.js) runs each delivery against an isolated in-memory instance of the same API. Its five-minute sessions have separate keys and data. Demo riders cannot receive evaluation orders.

### Test identities and isolation

The optional [test login page](public/roles.html) lets one reviewer switch roles within a disposable [scenario](src/roles.js). A random session ID in browser session storage authorizes only that scenario. The server generates separate JWT and webhook signing keys for its in-memory API. It keeps all four actor JWTs on the server and forwards a fixed set of actions through the same API handlers used by the evaluator. Switching to Admin never issues a main-service token. Signing out closes the database and invalidates the session. Expiry is ten minutes. DEMO_ENABLED gates both UI modes. EVAL_ENABLED independently gates the main actor factory.

This trades durable test accounts for a clean starting state and no shared passwords. Session state is local to one process. The demo role selector intentionally grants all four test identities to the holder of the temporary session. Production identity provisioning would require separate access controls.

## Data model

| SQLite structure | Identity and relationships | Purpose |
| --- | --- | --- |
| actors | UUID primary key. Rider rowid links to geo. | Role, capacity, coordinates and last server receipt time. |
| geo | R-tree entry keyed by actor rowid. | One bounding box per rider position, updated by a trigger on seen. |
| orders | UUID primary key. Customer, restaurant and nullable rider reference actors. Unique customer and idempotency key pair. | Status, total in minor units, payment flag, destination, timestamps and normalized checkout parameters. |
| payments | Provider event ID primary key. Unique order reference. | At most one successful payment per order. |
| jobs | Order reference as primary key. Indexed due time. | At most one pending dispatch job per order, including retries and offer deadlines. |
| offers | UUID primary key. References an order and a rider. | Offer history with expiration and state. Partial uniqueness allows at most one pending or accepted offer per order. |

An actor can participate in many orders. One order can have many expired offers and one assigned rider. Active load is derived from orders and live reservations, so releasing a slot requires no separate counter update.

## Order and payment lifecycle

| Operation | Actor | Guard and effect |
| --- | --- | --- |
| Create PLACED | Customer | A unique customer and idempotency key pair identifies the request. Matching fields return the existing order. Different fields return 409. |
| Mark paid | Signed webhook | The event must be payment.succeeded for the exact total of an unpaid PLACED order. |
| PLACED → ACCEPTED | Restaurant | Payment must have succeeded. |
| ACCEPTED → READY | Restaurant | Insert one job keyed by order ID in the same transaction. |
| Assign rider | Offered rider | Accept a live offer. The status remains READY until pickup. |
| READY → PICKED_UP → DELIVERED | Assigned rider | Pickup requires an assignment. Delivery releases capacity. |
| Cancel | Customer or restaurant | Customers may cancel while PLACED. Restaurants may cancel before pickup. Cancellation removes queued work, invalidates pending offers and releases capacity. |

Admins may perform legal status transitions. They cannot skip payment or the assignment requirement. The webhook handler verifies HMAC-SHA256 over the timestamp, a dot and the unmodified request bytes before parsing JSON. Signatures outside a five-minute window fail. Unique constraints on event ID and order ID prevent duplicate credit even when a provider sends a fresh event for the same order. Payment recording and the paid flag commit together. Refunds are outside the mock provider contract.

## Dispatch and concurrency

[dispatch.js](src/dispatch.js) polls every 100 ms for up to 25 due jobs. The worker runs outside the request handler. It acquires a SQLite write lock with BEGIN IMMEDIATE and re-reads due work under that lock. A failed transaction rolls back its changes and leaves the job available for retry.

**How does the service prevent double assignment?** A partial unique index permits only one pending or accepted offer per order. When a rider accepts, the transaction checks offer ownership, expiry, freshness and active load. It updates the order only if it is still READY and has no rider. Exactly one row must change. The same transaction marks the offer accepted and deletes the job. A duplicate acceptance gets 409. If cancellation wins first, acceptance cannot revive the order.

**How does the service protect capacity?** The worker counts each assigned READY or PICKED_UP order and every unexpired pending offer against the rider's capacity. For a capacity of two, one active delivery plus one pending offer leaves zero free slots. The write lock prevents competing workers from reserving the same last slot. Acceptance converts a reservation into an active order and checks capacity again.

**What happens after 30 seconds?** An offer is valid only while its expiry is strictly later than server time. A late accept gets 409 even if the worker has not marked the offer expired yet. At the next due tick the worker expires it and ranks candidates again. The previous rider is excluded for another 30 seconds. With no candidate, the worker retries after one second. A restart resumes due work from the persisted jobs table.

## Rider locations and tracking

Each ping replaces a rider's coordinates and server receipt time. A SQLite trigger updates the R-tree entry in the same write. The store retains one current position per rider. At a five-second interval, 100 riders produce roughly 20 location writes per second on average.

The worker searches a bounding box around the restaurant, filters stale or full riders and ranks the remaining candidates by great-circle distance within RADIUS_KM, default 5 km. A position exactly 60 seconds old is offline. The service retains existing assignments when a rider goes offline and reports a null ETA.

[tracking.js](src/tracking.js) sends a full snapshot on subscription, committed order updates and assigned rider pings. A ten-second refresh surfaces stale positions even without pings. Slow clients can be disconnected under backpressure. A reconnect reads the current snapshot without replaying missed events. Terminal updates end the stream.

For a fresh assigned rider, the ETA uses 180 seconds per kilometre. Before pickup it includes rider-to-restaurant distance, a 120-second handoff and restaurant-to-customer distance. After pickup it uses the remaining direct distance. Delivery yields zero. Traffic, road geometry and additional stops are not modeled.

## Trade-offs and operational limits

[support.js](src/support.js) exposes two tools, track_order and explain_delay. Authorization runs before routing and again when the selected tool reads the order. Gemini or NVIDIA Nemotron may select a tool but cannot choose the order ID or supply status text. If no key is configured or the provider fails, local rules select the tool. The response includes an operational reason such as AWAITING_RIDER or STALE_LOCATION. These describe observable conditions without attributing an unverified cause.

Per-actor token buckets allow bursts of 30 pings per ten seconds and 20 support questions per minute. Exceeding a limit returns 429. Bucket state resets on process restart.

SQLite WAL supports concurrent readers and one writer. Slow disks, dense candidate sets and large dispatch backlogs can stall the event loop. The [Compose volume](compose.yaml) retains the database across container replacements. The free [Render configuration](render.yaml) uses temporary storage. For multiple hosts, move transactional reservations and queue claims to shared storage, distribute committed updates to every SSE gateway and coordinate rate limits.

## Evidence and limits

- [Concurrency tests](test/concurrency.test.js) reopen a file-backed database and race six worker threads for a single slot, then six acceptances for one offer.
- [API tests](test/live.test.js) cover authorization, webhook replay, transitions, timeout handling, offline riders, SSE, ETA and mocked calls to both model providers and local fallback.
- [Demo test](test/demo.test.js) exercises an isolated delivery and checks that the main order table stays empty.
- [Simulator](scripts/simulate.js) checks uniqueness and capacity while riders move. In-process tests exclude production disk and network latency. They do not establish sustained throughput at 50,000 orders per day.

See the [README](README.md#verification) for commands and deployment settings.
