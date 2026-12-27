import { randomBytes } from "node:crypto";
import { allow, check, id, token } from "./common.js";
import { client, near } from "../scripts/client.js";
import { inProcess } from "../scripts/transport.js";

// A reviewer owns one disposable scenario, including all four test identities.
// No route here accepts an actor, order ID or signing key from the browser.
export async function newScenario(start, radius) {
  const key = randomBytes(32),
    secret = randomBytes(32);
  const app = start({
    key,
    secret,
    port: null,
    file: ":memory:",
    evaluation: true,
    demo: false,
    radius,
  });
  try {
    const api = client("http://demo", secret, inProcess(app.server));
    const {
      customers: [customer],
      restaurants: [restaurant],
      riders: [rider],
    } = await api.seed(1);
    const admin = { token: token({ id: id(), role: "admin" }, key) };
    const actors = { customer, restaurant, rider, admin };
    let role = "customer",
      order,
      step = 0;
    const checkout = id();
    const position = (step) => ({
      lat: near.lat + (0.014 * step) / 5,
      lng: near.lng + (0.0023 * step) / 5,
    });
    async function act(action) {
      if (Object.hasOwn(actors, action)) role = action;
      else if (action === "place") {
        allow(role === "customer");
        order = await api.place(customer, restaurant, checkout, 34900);
      } else if (action !== "state") {
        check(order, "Place an order first", 409);
        if (action === "pay") {
          allow(role === "customer");
          await api.pay(order);
        } else if (action === "accept") {
          allow(role === "rider");
          const [offer] = await api.offers(rider);
          check(offer, "No active offer. Wait for dispatch to retry.", 409);
          await api.accept(rider, offer);
        } else if (action === "move") {
          allow(role === "rider");
          check(
            order.status === "PICKED_UP" && step < 5,
            "No active route",
            409,
          );
          await api.ping(rider, position(step + 1));
          step++;
        } else {
          const transitions = {
            approve: "ACCEPTED",
            ready: "READY",
            pickup: "PICKED_UP",
            deliver: "DELIVERED",
            cancel: "CANCELLED",
          };
          check(Object.hasOwn(transitions, action), "Unknown action", 404);
          if (action === "ready" && (role === "restaurant" || role === "admin"))
            await api.ping(rider, position(step));
          order = await api.status(order, actors[role], transitions[action]);
        }
      }
      if (role === "rider" && ["rider", "state"].includes(action))
        await api.ping(rider, position(step));
      const offer = role === "rider" ? (await api.offers(rider))[0] : null;
      const view = { role, step, hasOrder: !!order, offer: !!offer };
      if (order) {
        if (role === "rider" && !order.rider_id && action !== "accept")
          return view;
        order = await api.call("orders/" + order.id, actors[role]);
        view.order = order;
        if (role === "admin") {
          view.queued = !!app.db.get(
            "SELECT 1 FROM jobs WHERE order_id=?",
            order.id,
          );
          view.offers = app.db.all(
            "SELECT state,expires FROM offers WHERE order_id=? ORDER BY expires",
            order.id,
          );
        }
      }
      return view;
    }
    return { act, close: app.close };
  } catch (error) {
    app.close();
    throw error;
  }
}
