// The relay under test: pill-link/cf's own Worker and Durable Object, whole and unchanged. workerd-host.mjs copies this
// file into a scratch folder with `RELAY_SOURCE` made the checkout's `cf/src/index.ts`. The one addition is in front of
// them: a device says which address it stands for in `x-bench-ip`, since every device of a benchmark dials from
// loopback and the relay rightly holds one address to 32 tunnels a hub. Local only, never deployed.

import worker from "RELAY_SOURCE";

export * from "RELAY_SOURCE";

type Fetch = NonNullable<typeof worker.fetch>;

export default {
  ...worker,
  fetch(request: Parameters<Fetch>[0], env: Parameters<Fetch>[1], ctx: Parameters<Fetch>[2]) {
    const ip = request.headers.get("x-bench-ip");
    if (!ip) return worker.fetch(request, env, ctx);
    const named = new Request(request);
    named.headers.set("CF-Connecting-IP", ip);
    return worker.fetch(named as typeof request, env, ctx);
  },
};
