const el = (id) => document.getElementById(id);
const start = el("start"),
  state = el("connection"),
  answer = el("answer"),
  route = el("route");
const questions = document.querySelectorAll(".questions button");
const steps = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
let session, events;
function render(order) {
  const index = steps.indexOf(order.status);
  el("reference").textContent = "Order #" + order.id.slice(0, 8) + " · Mumbai";
  el("eta").textContent =
    index === 4
      ? "Delivered"
      : order.eta_seconds == null
        ? "Awaiting pickup"
        : Math.max(1, Math.ceil(order.eta_seconds / 60)) + " min";
  document.querySelectorAll("li").forEach((node, i) => {
    node.className = i === index ? "current" : i < index ? "done" : "";
    if (i === 2)
      node.textContent = order.rider_id ? "Rider assigned" : "Ready for pickup";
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
    start.textContent = "New delivery";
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
  state.className = "";
  start.disabled = false;
  start.textContent = "Try again";
  answer.textContent = message;
}
start.onclick = async () => {
  start.disabled = true;
  start.textContent = "Starting…";
  session = null;
  questions.forEach((q) => (q.disabled = true));
  answer.textContent = "Connecting to the kitchen…";
  try {
    session = await post("/demo");
    events = new EventSource("/demo/" + session.key + "/track");
    render(session.order);
    events.onmessage = (e) => {
      state.textContent = "Live tracking";
      state.className = "live";
      render(JSON.parse(e.data));
    };
    events.onerror = () =>
      failed("Connection lost. Start a new delivery to try again.");
    start.textContent = "Delivery in progress";
    answer.textContent = "Ask for an update based on the latest order data.";
    questions.forEach((q) => (q.disabled = false));
  } catch (e) {
    failed(e.message);
  }
};
for (const button of questions)
  button.onclick = async () => {
    const current = session;
    questions.forEach((q) => (q.disabled = true));
    answer.textContent = "Checking the order…";
    try {
      const result = await post("/demo/" + current.key + "/ask", {
        question: button.textContent,
        order_id: current.order.id,
      });
      if (current === session) answer.textContent = result.answer;
    } catch (e) {
      if (current === session) answer.textContent = e.message;
    } finally {
      if (session === current) questions.forEach((q) => (q.disabled = false));
    }
  };
