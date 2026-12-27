const el = (id) => document.getElementById(id);
const start = el("start"),
  state = el("connection"),
  answer = el("answer"),
  route = el("route");
const questions = document.querySelectorAll(".questions button");
function enableSupport(enabled) {
  document
    .querySelectorAll(".questions button,#ask input,#ask button")
    .forEach((node) => (node.disabled = !enabled));
}
function selectTab(id) {
  for (const button of document.querySelectorAll("[data-tab]")) {
    const selected = button.dataset.tab === id;
    button.setAttribute("aria-pressed", String(selected));
    el(button.dataset.tab).hidden = !selected;
  }
}
for (const button of document.querySelectorAll("[data-tab]"))
  button.onclick = () => selectTab(button.dataset.tab);
document.querySelector('a[href="#dispatch"]').onclick = () =>
  selectTab("riders");
function showRiders(d) {
  el("radius").textContent =
    "Search radius " + d.radius + " km · Slots include pending offers";
  el("candidates").replaceChildren(
    ...d.riders
      .slice()
      .sort((a, b) => a.meters - b.meters)
      .map((r) => {
        const row = document.createElement("tr");
        if (r.selected) row.className = "chosen";
        for (const value of [
          r.label,
          r.meters + " m",
          r.reserved + r.used + " / " + r.capacity,
          r.selected
            ? d.offer
            : r.expired
              ? "expired"
              : r.meters > d.radius * 1000
                ? "Outside"
                : "Available",
        ]) {
          row.insertCell().textContent = value;
        }
        return row;
      }),
  );
}
async function preview() {
  try {
    const res = await fetch("/demo/preview");
    if (!res.ok) return;
    const d = await res.json();
    if (!session && !start.disabled) showRiders(d);
  } catch {
    /* A delivery also supplies the rider list. */
  }
}
preview();
function inspect(order) {
  const d = order.dispatch;
  el("event").textContent = JSON.stringify(order, null, 2);
  if (!d) {
    el("queue").textContent = "Unavailable";
    el("decision").textContent =
      "The tracking stream did not include dispatch details. Reload after updating the server.";
    el("candidates").replaceChildren();
    el("radius").textContent = "";
    return;
  }
  const c = d.checks;
  const selected = d.riders.find((r) => r.selected);
  el("queue").textContent = d.queued
    ? "In dispatch queue"
    : order.rider_id
      ? order.status === "DELIVERED"
        ? "Complete"
        : "Assigned"
      : "Awaiting kitchen";
  el("decision").textContent = selected
    ? d.offer === "pending"
      ? selected.label +
        " has a 30-second offer. One slot is reserved." +
        (d.timeout && !c.late
          ? " Waiting for expiry before trying the next rider."
          : "")
      : selected.label +
        " accepted the offer from " +
        selected.meters +
        " m away." +
        (order.status === "DELIVERED" ? " Delivery freed the slot." : "")
    : "The nearest available rider gets the first offer when the food is ready.";
  showRiders(d);
  el("queue").className = selected ? "active" : "";
  function result(id, text, ok) {
    const node = el(id);
    node.textContent = text || "Waiting";
    node.className = text ? (ok ? "pass" : "fail") : "";
  }
  result(
    "checkout",
    c.uniqueOrders + " order" + (c.uniqueOrders === 1 ? "" : "s"),
    c.uniqueOrders === 1,
  );
  for (const [id, expected] of [
    ["role", 403],
    ["unpaid", 409],
    ["replay", 409],
  ]) {
    result(
      id,
      c[id] && "HTTP " + c[id] + (c[id] === expected ? " · blocked" : ""),
      c[id] === expected,
    );
  }
  el("lateRow").hidden = !d.timeout;
  result(
    "late",
    c.late &&
      "HTTP " + c.late + " · " + (c.late === 409 ? "blocked" : "unexpected"),
    c.late === 409,
  );
  result("payment", order.paid ? "Verified" : null, true);
  result(
    "accepts",
    c.accepts && "HTTP " + c.accepts.join(" / "),
    c.accepts?.join() === "200,409",
  );
  el("count").textContent =
    document.querySelectorAll("#checks dd.pass").length +
    "/" +
    (d.timeout ? 7 : 6);
}
const steps = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
let session, events;
function render(order) {
  const index = steps.indexOf(order.status);
  el("reference").textContent = "Order #" + order.id.slice(0, 8) + " · Mumbai";
  const assigned = order.rider_id;
  const labels = [
    "Order placed",
    "Preparing food",
    assigned ? "Rider assigned" : "Ready for pickup",
    "Out for delivery",
    "Delivered",
  ];
  el("eta").textContent = labels[index] ?? order.status;
  el("caption").textContent =
    index === 4
      ? "Your order arrived at home."
      : order.eta_seconds != null
        ? "Estimated arrival in " +
          Math.max(1, Math.ceil(order.eta_seconds / 60)) +
          " min"
        : [
            order.paid
              ? "Payment verified. Waiting for the kitchen."
              : "Confirming payment…",
            "The kitchen is preparing your order.",
            assigned
              ? "Waiting for a fresh rider location."
              : "Finding an available rider.",
            "Waiting for a fresh rider location.",
          ][index];
  document.querySelectorAll("#steps li").forEach((node, i) => {
    node.className =
      index === 4 || i < index ? "done" : i === index ? "current" : "";
    node.textContent = labels[i];
  });
  const loc = order.rider_location;
  const fraction =
    index === 4
      ? 1
      : loc
        ? Math.max(0, Math.min(1, (loc.lat - 19.076) / 0.014))
        : 0;
  const length = route.getTotalLength();
  el("progress").setAttribute("d", route.getAttribute("d"));
  el("progress").setAttribute(
    "stroke-dasharray",
    fraction * length + " " + length,
  );
  const pos = route.getPointAtLength(length * fraction);
  const approach = loc ? Math.max(0, (19.076 - loc.lat) / 0.003) : 0;
  el("rider").setAttribute(
    "transform",
    "translate(" +
      (pos.x - 58 * approach) +
      " " +
      (pos.y + 18 * approach) +
      ")",
  );
  el("rider").setAttribute("visibility", loc ? "visible" : "hidden");
  if (index === 4) {
    events.close();
    state.textContent = "Delivered";
    start.disabled = false;
    el("timeout").disabled = false;
    el("startText").textContent = "New delivery";
  }
}
async function post(path, data = {}) {
  const res = await fetch(path, {
    method: "POST",
    body: JSON.stringify(data),
    headers: { "Content-Type": "application/json" },
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error.message);
  return value;
}
function failed(message) {
  events?.close();
  state.textContent = "Tracking paused";
  state.className = "tag";
  start.disabled = false;
  el("timeout").disabled = false;
  el("startText").textContent = "Try again";
  answer.textContent = message;
  el("queue").textContent = "Paused";
  el("decision").textContent = message;
}
start.onclick = async () => {
  start.disabled = true;
  el("timeout").disabled = true;
  el("startText").textContent = "Starting…";
  session = null;
  state.className = "tag";
  state.textContent = "Connecting…";
  el("count").textContent = "";
  el("queue").className = "";
  el("queue").textContent = "Starting";
  el("event").textContent = "Connecting to order stream…";
  el("decision").textContent = "Checking nearby riders…";
  el("candidates").replaceChildren();
  el("radius").textContent = "";
  el("lateRow").hidden = !el("timeout").checked;
  for (const dd of document.querySelectorAll("#checks dd")) {
    dd.className = "";
    dd.textContent = "—";
  }

  enableSupport(false);
  el("source").textContent = "";
  el("question").value = "";
  answer.textContent = "Connecting to the kitchen…";
  try {
    session = await post(el("timeout").checked ? "/demo/timeout" : "/demo");
    events = new EventSource("/demo/" + session.key + "/track");
    render(session.order);
    events.onmessage = (e) => {
      state.textContent = "Live tracking";
      state.className = "tag live";
      const update = JSON.parse(e.data);
      inspect(update);
      render(update);
    };
    events.onerror = () =>
      failed("Connection lost. Start a new delivery to try again.");
    el("startText").textContent = "In progress";
    answer.textContent = "Ask for an update based on the latest order data.";
    enableSupport(true);
  } catch (e) {
    failed(e.message);
  }
};
async function ask(question) {
  const current = session;
  if (!current || !question.trim()) return;
  enableSupport(false);
  answer.textContent = "Checking the order…";
  el("source").textContent = "";
  try {
    const result = await post("/demo/" + current.key + "/ask", {
      question,
      order_id: current.order.id,
    });
    if (current !== session) return;
    answer.textContent = result.answer;
    const provider = {
      gemini: "Google Gemini",
      nemotron: "NVIDIA Nemotron",
      local: "Local rules",
    }[result.provider];
    el("source").textContent =
      provider + " · " + result.tool + " · " + result.delay_reason;
  } catch (e) {
    if (current === session) answer.textContent = e.message;
  } finally {
    if (current === session) enableSupport(true);
  }
}
for (const button of questions) button.onclick = () => ask(button.textContent);
el("ask").onsubmit = (e) => {
  e.preventDefault();
  ask(el("question").value);
};
