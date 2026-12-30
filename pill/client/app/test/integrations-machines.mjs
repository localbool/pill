// What each machine says of its sandbox, for a page of the demo's: its machines say nothing of it.

/**
 * A script for `Page.addScriptToEvaluateOnNewDocument`: in the hub's `integration.catalog` answer each of `nodes` holds
 * a call from another machine, or (`sessionStorage.__gate` "cannot") does not. As integrations-proxy-default-shots.mjs
 * gives it.
 */
export const holdsCalls = (nodes) => `(() => {
  const nodes = ${JSON.stringify(nodes)}, reqs = new Set(), Real = globalThis.Worker;
  const holds = () => { try { return sessionStorage.getItem('__gate') !== 'cannot'; } catch { return true; } };
  globalThis.Worker = class extends Real {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (ev) => {
        const d = ev.data;
        if (!d || d.op !== 'reply' || !reqs.delete(d.req) || !d.value || typeof d.value !== 'object') return;
        const caps = d.value.node_capabilities ?? {};
        for (const n of nodes) caps[n] = { ...caps[n], sandboxes_integrations: holds(), sandboxes_offline_integrations: holds(), online: true };
        d.value.node_capabilities = caps;
      });
    }
    postMessage(m, ...rest) {
      if (m?.op === 'get' && m.ask?.what === 'read' && m.ask.name === 'integration.catalog') reqs.add(m.req);
      return super.postMessage(m, ...rest);
    }
  };
})();`;
