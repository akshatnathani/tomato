import { string } from "./common.js";

function classify(o) {
  const age = Date.now() - o.status_since;
  if (["DELIVERED", "CANCELLED"].includes(o.status)) return "CLOSED";
  if (!o.paid) return "AWAITING_PAYMENT";
  if (o.status === "PLACED") return "AWAITING_RESTAURANT";
  if (o.status === "ACCEPTED")
    return age > 1200000 ? "LONG_PREPARATION" : "PREPARING";
  if (!o.rider_id) return "AWAITING_RIDER";
  if (!o.rider_location.online) return "STALE_LOCATION";
  if (o.status === "READY") return "AWAITING_PICKUP";
  return "IN_TRANSIT";
}
const reasons = {
  CLOSED: "Tracking has ended.",
  AWAITING_PAYMENT: "Payment has not been confirmed.",
  AWAITING_RESTAURANT: "The restaurant has not accepted yet.",
  LONG_PREPARATION: "Preparation has taken over 20 minutes.",
  PREPARING: "The restaurant has not marked the order ready.",
  AWAITING_RIDER: "No rider has accepted yet.",
  STALE_LOCATION: "The rider location is over a minute old.",
  AWAITING_PICKUP: "A rider is assigned and pickup is pending.",
  IN_TRANSIT: "The rider has collected the order.",
};
// The model can select an intent only. It cannot supply an identity or response facts.
const toolsForRouting = [
  ["track_order", "Look up current order status, rider position or ETA."],
  ["explain_delay", "Explain why an order is late or taking a long time."],
].map(([name, description]) => ({
  type: "function",
  function: {
    name,
    description,
    parameters: { type: "object", properties: {} },
  },
}));

async function choose(question) {
  const env = process.env;
  const provider =
    env.AI_PROVIDER || (env.GEMINI_API_KEY ? "gemini" : "nemotron");
  const config = {
    gemini: {
      endpoint:
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      key: env.GEMINI_API_KEY,
      model: env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    },
    nemotron: {
      endpoint: "https://integrate.api.nvidia.com/v1/chat/completions",
      key: env.NVIDIA_API_KEY,
      model: env.NVIDIA_MODEL || "nvidia/nemotron-3-super-120b-a12b",
    },
  }[provider];
  if (config?.key) {
    try {
      const response = await fetch(config.endpoint, {
        method: "POST",
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: "Bearer " + config.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: config.model,
          messages: [
            {
              role: "system",
              content:
                "Select exactly one tool for this order question. Do not answer in prose.",
            },
            { role: "user", content: question },
          ],
          tools: toolsForRouting,
          tool_choice: provider === "gemini" ? "required" : "auto",
          ...(provider === "nemotron" ? { reasoning_effort: "none" } : {}),
        }),
      });
      if (response.ok) {
        const name = (await response.json()).choices?.[0]?.message
          ?.tool_calls?.[0]?.function?.name;
        if (toolsForRouting.some((t) => t.function.name === name))
          return { name, provider };
      } else {
        await response.body?.cancel();
      }
    } catch {
      /* The local route remains available on provider failure. */
    }
  }
  return {
    provider: "local",
    name: /late|why|delay|taking/i.test(question)
      ? "explain_delay"
      : "track_order",
  };
}
export async function support(question, read) {
  const { name, provider } = await choose(string(question));
  const tools = {
    track_order() {
      const order = read();
      const r = order.rider_location;
      return {
        order,
        detail: r?.online
          ? " Rider position is " +
            r.lat.toFixed(5) +
            ", " +
            r.lng.toFixed(5) +
            "."
          : "",
      };
    },
    explain_delay() {
      const order = read();
      const minutes = Math.floor((Date.now() - order.status_since) / 60000);
      return {
        order,
        detail:
          classify(order) === "CLOSED"
            ? ""
            : " This stage has lasted " +
              minutes +
              " min. No further cause is confirmed.",
      };
    },
  };
  const { order, detail } = tools[name]();
  const delay_reason = classify(order);
  const minutes =
    order.eta_seconds == null ? null : Math.ceil(order.eta_seconds / 60);
  const eta =
    minutes && minutes > 0 ? " Estimated arrival in " + minutes + " min." : "";
  return {
    answer:
      "Order status is " +
      order.status +
      ". " +
      reasons[delay_reason] +
      detail +
      eta,
    tool: name,
    provider,
    delay_reason,
    order,
  };
}
