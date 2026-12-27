import { check } from "./common.js";

// Token buckets are local to this single instance. Expire idle callers lazily.
export function limiter(burst, period) {
  const buckets = new Map();
  let sweep = 0;
  return (key) => {
    const now = Date.now();
    if (now >= sweep) {
      for (const [id, b] of buckets)
        if (b.at <= now - period) buckets.delete(id);
      sweep = now + period;
    }
    const prev = buckets.get(key) ?? { at: now, left: burst };
    const available = Math.min(
      burst,
      prev.left + ((now - prev.at) * burst) / period,
    );
    check(available >= 1, "Rate limit exceeded", 429);
    buckets.set(key, { left: available - 1, at: now });
  };
}
