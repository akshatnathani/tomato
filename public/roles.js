const el = (id) => document.getElementById(id);
const roles = document.querySelectorAll("[data-role]");
let session = sessionStorage.getItem("tomato-review"),
  busy = false,
  timer;
const names = {
  customer: "Customer",
  restaurant: "Restaurant",
  rider: "Rider",
  admin: "Admin",
};
function action(key, label) {
  const button = document.createElement("button");
  button.textContent = label;
  button.onclick = () => run(key);
  el("actions").append(button);
}
function detail(name, value) {
  const row = document.createElement("div");
  for (const [tag, text] of [
    ["dt", name],
    ["dd", value],
  ]) {
    const cell = document.createElement(tag);
    cell.textContent = text;
    row.append(cell);
  }
  el("facts").append(row);
}
function display(view) {
  const { role, order, step } = view;
  for (const button of roles)
    button.setAttribute("aria-pressed", button.dataset.role === role);
  el("logout").hidden = false;
  el("identity").textContent = "Signed in as " + names[role];
  el("actions").replaceChildren();
  el("facts").replaceChildren();
  let title = "Tomato Kitchen · ₹349",
    hint = "";
  const status = order?.status;
  if (order) {
    detail("Order", "#" + order.id.slice(0, 8));
    detail("Payment", order.paid ? "Paid" : "Pending");
    detail("Delivery", status.replaceAll("_", " "));
    if (order.rider_id) detail("Rider", "Assigned");
    if (order.eta_seconds != null)
      detail("ETA", Math.ceil(order.eta_seconds / 60) + " min");
    if (role === "admin") {
      detail("Dispatch job", view.queued ? "Queued" : "No pending job");
      detail("Offers", view.offers.map((o) => o.state).join(", ") || "None");
    }
  }
  if (!view.hasOrder) {
    hint = "Place a sample order as the customer.";
    if (role === "customer") action("place", "Place order");
    else action("customer", "Switch to customer");
  } else if (role === "rider" && !order) {
    title = view.offer ? "Delivery offer" : "Waiting for an offer";
    hint = view.offer
      ? "Accept within the 30-second offer window."
      : "Only assigned orders are visible here. Check the restaurant or admin view for progress.";
    if (view.offer) action("accept", "Accept offer");
    else action("restaurant", "Switch to restaurant");
  } else if (["DELIVERED", "CANCELLED"].includes(status)) {
    title = status === "DELIVERED" ? "Order delivered" : "Order cancelled";
    hint = "Sign out to reset this order and try again.";
    action("logout", "End session");
  } else {
    const [next, command, label, description] = !order.paid
      ? [
          "customer",
          "pay",
          "Pay ₹349",
          "Confirm a simulated payment through the signed webhook.",
        ]
      : status === "PLACED"
        ? [
            "restaurant",
            "approve",
            "Accept order",
            "Payment confirmed. The restaurant can now accept.",
          ]
        : status === "ACCEPTED"
          ? [
              "restaurant",
              "ready",
              "Mark ready",
              "Send the order to the dispatch queue.",
            ]
          : status === "READY"
            ? [
                "rider",
                "pickup",
                "Pick up order",
                order.rider_id
                  ? "The rider can collect the food."
                  : "Switch to the rider to check for a dispatch offer.",
              ]
            : step < 5
              ? [
                  "rider",
                  "move",
                  "Move rider",
                  "Send the next location update. " +
                    step +
                    " of 5 stops reached.",
                ]
              : [
                  "rider",
                  "deliver",
                  "Mark delivered",
                  "The rider is at the destination.",
                ];
    hint = description;
    if (role === next) action(command, label);
    else action(next, "Switch to " + next);
    if (
      (role === "customer" && status === "PLACED") ||
      (["restaurant", "admin"].includes(role) && status !== "PICKED_UP")
    )
      action("cancel", "Cancel order");
  }
  el("title").textContent = title;
  el("hint").textContent = hint;
  if (
    (role === "rider" && !order && view.hasOrder && !view.offer) ||
    (role === "admin" && view.queued)
  )
    timer = setTimeout(() => run("state"), 2500);
}
async function request(path) {
  const res = await fetch("/demo/" + path, {
    method: "POST",
    headers: session ? { Authorization: "Bearer " + session } : {},
  });
  const data = await res.json();
  if (res.status === 401) {
    session = null;
    sessionStorage.removeItem("tomato-review");
    location.reload();
  }
  if (!res.ok) throw Error(data.error.message);
  return data;
}
async function run(command) {
  if (busy) return;
  if (command === "cancel" && !confirm("Cancel this demo order?")) return;
  busy = true;
  clearTimeout(timer);
  el("notice").textContent = "";
  try {
    if (!session) {
      session = (await request("login")).session;
      sessionStorage.setItem("tomato-review", session);
    }
    const data = await request("roles/" + command);
    if (command === "logout") {
      sessionStorage.removeItem("tomato-review");
      location.reload();
      return;
    }
    display(data);
  } catch (e) {
    el("notice").textContent = e.message;
    if (session && command !== "state")
      try {
        display(await request("roles/state"));
      } catch {}
  } finally {
    busy = false;
  }
}
for (const button of roles) button.onclick = () => run(button.dataset.role);
el("logout").onclick = () => run("logout");
if (session) run("state");
