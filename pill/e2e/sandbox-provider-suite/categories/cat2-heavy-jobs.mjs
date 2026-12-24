// Category 2: heavy jobs. First as pill-hub runs one, against the plugin
// directly (lib/jobproto.mjs: the hub's own shell lines): a folder over
// 4 MiB sent in pieces and checked by SHA-256, a setsid'd command outliving
// every short exec, its output streamed look by look, a non-zero exit, a
// timeout ended hard. Then the plugin's own size / GPU refusals, and, on the
// test hub, a real `job.start` with `sandbox: {}` plus the hub's max-size
// ceiling and GPU routing (once the hub has SP-0b).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noise, runJob, sendArchive, sha256, tarGz } from "../lib/jobproto.mjs";
import { skip } from "../lib/scorecard.mjs";
import { sp0bGates } from "../lib/hubenv.mjs";
import { box, drop, needHub, needLifecycle, mockCalls } from "./common.mjs";

export const id = 2;

function bigFolder(ctx, name) {
  const dir = ctx.run.dir("tmp", name);
  const big = noise(6 * 1024 * 1024 + 7, 2);
  writeFileSync(join(dir, "big.bin"), big);
  writeFileSync(join(dir, "name.txt"), `${name}\n`);
  mkdirSync(join(dir, "src/nested"), { recursive: true });
  writeFileSync(join(dir, "src/nested/lib.rs"), "pub fn e2e() -> u8 { 42 }\n");
  return { dir, sha: sha256(big) };
}

export async function run(ctx, cat) {
  const p = ctx.plugin;
  let sid = null;
  const ensureBox = async () => {
    if (!sid) sid = (await box(ctx, "c2-jobs")).id;
    return sid;
  };
  try {
    await cat.check("upload-over-4mib-sha256", async () => {
      needLifecycle(ctx);
      const id = await ensureBox();
      const { dir, sha } = bigFolder(ctx, "c2-folder");
      const archive = tarGz(dir);
      const job = `e2e${ctx.runId}up`;
      const sent = `${ctx.stateDir}/pill-job-${job}.b64`;
      const up = await sendArchive(p, id, archive, sent);
      if (up.pieces < 2) throw new Error(`only ${up.pieces} piece: the folder must take several 4 MiB pieces`);
      const r = await runJob(p, id, "(sha256sum big.bin 2>/dev/null || shasum -a 256 big.bin) | cut -d' ' -f1; cat name.txt; cat src/nested/lib.rs", { job, sent, stateDir: ctx.stateDir, timeoutMs: 300_000 });
      if (r.exit !== 0) throw new Error(`the job exited ${r.exit}${r.unpackFailed ? " (the folder could not be unpacked)" : ""}: ${r.err.slice(-300)}`);
      if (!r.out.includes(`${sha}\nc2-folder\n`)) throw new Error(`the folder did not arrive whole: ${r.out.slice(0, 200)}`);
      cat.metric("uploadBytes", up.bytes);
      cat.metric("uploadPieces", up.pieces);
      return `${up.archiveBytes} B archive → ${up.bytes} B base64 in ${up.pieces} pieces, SHA-256 checked in the sandbox; unpacked and big.bin's SHA-256 matches`;
    });

    await cat.check("setsid-survives-and-streams", async () => {
      needLifecycle(ctx);
      const id = await ensureBox();
      const partial = [];
      // 15 s: long enough for 3+ short execs even where one exec takes ~3 s (InstaBox: TLS + its own ~2 s).
      const r = await runJob(p, id, "i=1; while [ $i -le 15 ]; do echo tick $i; i=$((i+1)); sleep 1; done; echo bye >&2", {
        lookMs: 700,
        stateDir: ctx.stateDir,
        timeoutMs: 120_000,
        onLook: ({ out, done }) => {
          if (!done && out.includes("tick 1") && !out.includes("tick 15")) partial.push(out.split("\n").filter(Boolean).length);
        },
      });
      if (r.exit !== 0) throw new Error(`exit ${r.exit}`);
      if (r.looks < 3) throw new Error(`only ${r.looks} looks: the command did not outlive the exec that started it`);
      if (!partial.length) throw new Error("no look saw part of the output before the end: nothing streamed");
      if (!r.out.includes("tick 15") || !r.err.includes("bye")) throw new Error("the output is not whole");
      return `ran ${r.ms} ms across ${r.looks} short execs; ${partial.length} look(s) streamed partial output (${partial.join(",")} lines) before the exit; stderr apart`;
    });

    await cat.check("non-zero-exit", async () => {
      needLifecycle(ctx);
      const id = await ensureBox();
      const r = await runJob(p, id, "echo before; echo oops >&2; exit 42", { lookMs: 500, stateDir: ctx.stateDir });
      if (r.exit !== 42) throw new Error(`exit ${r.exit}, not 42`);
      if (!r.out.includes("before") || !r.err.includes("oops")) throw new Error("output lost on a failing job");
      return "exit 42 passed through with its stdout and stderr";
    });

    await cat.check("timeout-hard-cleanup", async () => {
      needLifecycle(ctx);
      const id = await ensureBox();
      const r = await runJob(p, id, "sleep 600 & echo $! > .pill-e2e-child.pid; wait", { lookMs: 500, timeoutMs: 4_000, stateDir: ctx.stateDir });
      if (!r.timedOut) throw new Error("the job did not run past its timeout");
      const alive = await p.call(["exec", "--", id, "sh", "-c", "p=$(cat .pill-e2e-child.pid 2>/dev/null); [ -n \"$p\" ] && kill -0 \"$p\" 2>/dev/null && echo alive || echo gone"]);
      if (!alive.stdout.includes("gone")) throw new Error("the job's child process outlived its end");
      const files = await p.call(["exec", "--", id, "sh", "-c", `[ -d ${r.dir} ] && echo left || echo clean`]);
      if (!files.stdout.includes("clean")) throw new Error("the job's files were left behind");
      // The sandbox goes, however the job ended.
      await p.ok(["destroy", "--", id]);
      const after = await p.call(["status", "--", id]);
      if (!(p.errorCode(after) === "not_found" || after.json?.state === "destroyed")) throw new Error("the sandbox outlived the timed-out job");
      sid = null;
      return "timed out at 4 s; its process group killed (child gone), its files dropped, its sandbox destroyed";
    });

    await cat.check("plugin-size-gpu-bounds", async () => {
      needLifecycle(ctx);
      const res = p.resources();
      if (!res) skip("not_declared", "describe.resources not declared (v1.2): the plugin states no sizes or ceilings");
      const opts = p.createOptions();
      const said = [];
      const refused = async (extra, what) => {
        const r = await p.call(["create", "--image", ctx.opts.image, "--thread", ctx.tag("c2-bounds"), ...extra]);
        if (r.code === 0) {
          if (r.json?.id) await drop(ctx, r.json.id);
          throw new Error(`${what} was accepted: the plugin must refuse past its own ceiling`);
        }
        said.push(`${what} → ${p.errorCode(r) ?? `exit ${r.code}`}`);
      };
      if (opts.includes("vcpu") && res.max_vcpu) await refused(["--vcpu", String(res.max_vcpu * 4)], `--vcpu ${res.max_vcpu * 4}`);
      if (opts.includes("ram_gb") && res.max_ram_gb) await refused(["--ram_gb", String(res.max_ram_gb * 4)], `--ram_gb ${res.max_ram_gb * 4}`);
      if (opts.includes("gpu")) await refused(["--gpu", "PILL-E2E-NO-SUCH-GPU"], "an unknown --gpu");
      if (opts.includes("size")) await refused(["--size", "pill-e2e-no-such-size"], "an unknown --size");
      const gpus = Array.isArray(res.gpus) ? res.gpus : [];
      if (opts.includes("gpu") && gpus.length) {
        // The cheapest GPU it lists, for one short job (a live GPU spends; the run is --live already).
        const gpu = gpus[0];
        let made;
        try {
          made = await box(ctx, "c2-gpu", ["--gpu", gpu]);
        } catch (e) {
          // Every ceiling above held; the account's plan just has no GPU (a Free plan): the provider's limit,
          // not the plugin's bug. The bounds pass; only the live GPU job is skipped, and said so.
          if (e?.code === "payment_required") return `${said.join("; ")}; live GPU job skipped: --gpu ${gpu} → payment_required (the account's plan has no GPU)`;
          throw e;
        }
        try {
          const r = await p.call(["exec", "--", made.id, "sh", "-c", "nvidia-smi -L 2>/dev/null || echo no-nvidia-smi"], { timeoutMs: 120_000 });
          said.push(`--gpu ${gpu} made a sandbox (${r.stdout.trim().split("\n")[0].slice(0, 80)})`);
          if (ctx.mock) {
            const created = mockCalls(ctx.mock).filter((c) => c.cmd === "create" && c.args.includes("--gpu") && c.args.includes(gpu));
            if (!created.length) throw new Error("the GPU was not passed to create");
          }
        } finally {
          await drop(ctx, made.id);
        }
      } else said.push(gpus.length ? "GPUs listed but create takes no --gpu" : "no GPUs declared: GPU routing skipped");
      if (said.length === 1 && !opts.some((o) => ["vcpu", "ram_gb", "gpu", "size"].includes(o))) skip("not_declared", "create takes none of size, vcpu, ram_gb, gpu");
      return said.join("; ");
    });

    await cat.check("hub-job-start-sandbox", async () => {
      needHub(ctx, { node: true });
      const { thread } = await ctx.hubMachineThread();
      const { dir, sha } = bigFolder(ctx, "c2-hub-folder");
      const j = await ctx.hub.jobStart({ thread, command: "(sha256sum big.bin 2>/dev/null || shasum -a 256 big.bin) | cut -d' ' -f1; cat name.txt", sandbox: { provider: ctx.hubProvider.id, folder: dir } });
      if (!j.id) throw new Error(`job.start: ${JSON.stringify(j.out).slice(0, 400)}`);
      const row = await ctx.hub.jobEnd(j.id, 600_000);
      const text = await ctx.hub.jobOutput(j.id);
      if (row.state !== "done" || row.exit_code !== 0) throw new Error(`job ${row.state} exit ${row.exit_code}: ${(row.reason ?? text).slice(-300)}`);
      if (!text.includes(`${sha}\nc2-hub-folder\n`)) throw new Error("the folder did not arrive whole through the hub");
      const failing = await ctx.hub.jobStart({ thread, command: "echo nope; exit 42", sandbox: { provider: ctx.hubProvider.id, upload: false } });
      const frow = await ctx.hub.jobEnd(failing.id, 300_000);
      if (frow.exit_code !== 42) throw new Error(`a failing job's exit came back as ${frow.exit_code} (${frow.state})`);
      return `job.start sandbox:{provider, folder} → done, exit 0, 6 MiB folder intact through the hub; a failing job → ${frow.state}, exit 42`;
    });

    await cat.check("hub-max-size-and-gpu", async () => {
      needHub(ctx, { node: true });
      const gates = sp0bGates(await ctx.hub.registry());
      if (!gates.present) skip("pending_sp0b", "the hub has no per-provider max job size or Allow GPUs yet (Wave SP-0b): job size/GPU enforcement is not testable on this build");
      const { thread } = await ctx.hubMachineThread();
      const pid = ctx.hubProvider.id;
      const said = [];
      const res = p.resources() ?? {};
      const sizes = (res.sizes ?? []).map((s) => s.name);
      // What this check changes on the run's provider, put back in `finally` whether it passes or not: a max size
      // or GPU setting left behind would refuse or reroute every later category's hub jobs. Put back as it was,
      // read once before anything is changed: a provider the hub cannot show is not changed at all.
      const was = (await ctx.hub.providers()).find((x) => x.id === pid);
      if (!was) throw new Error(`the hub does not show provider ${pid}: its max size and GPUs are left as they are`);
      const before = {
        max_size: was.sizing?.max_size ?? "",
        allow_gpu: was.sizing?.allow_gpu === true,
        max_gpu: was.sizing?.max_gpu ?? "",
        use_for_heavy_jobs: was.use_for_heavy_jobs === true,
      };
      const restore = {};
      try {
        if (gates.maxSize && sizes.length >= 2) {
          restore.max_size = before.max_size;
          const upd = await ctx.hub.cmd("sandbox_provider.update", { provider: pid, max_size: sizes[0] });
          if (!upd.ok) throw new Error(`sandbox_provider.update max_size: ${JSON.stringify(upd).slice(0, 300)}`);
          const big = await ctx.hub.jobStart({ thread, command: "true", sandbox: { provider: pid, upload: false, size: sizes[sizes.length - 1] } });
          const refusedNow = !big.out.ok || (big.id && (await ctx.hub.jobEnd(big.id, 120_000)).state === "failed");
          if (!refusedNow) throw new Error(`a job of size ${sizes[sizes.length - 1]} ran past the max ${sizes[0]}`);
          said.push(`size ${sizes[sizes.length - 1]} refused past max ${sizes[0]}`);
        }
        const gpus = res.gpus ?? [];
        if (gates.allowGpu && gpus.length) {
          const off = await ctx.hub.jobStart({ thread, command: "true", sandbox: { provider: pid, upload: false, gpu: gpus[0] } });
          if (off.out.ok && off.id && (await ctx.hub.jobEnd(off.id, 120_000)).state === "done") throw new Error("a GPU job ran with Allow GPUs off");
          said.push("GPU refused with Allow GPUs off");
          if (gpus.length >= 2) {
            Object.assign(restore, { allow_gpu: before.allow_gpu, max_gpu: before.max_gpu, use_for_heavy_jobs: before.use_for_heavy_jobs });
            await ctx.hub.cmd("sandbox_provider.update", { provider: pid, allow_gpu: true, max_gpu: gpus[0], use_for_heavy_jobs: true });
            const past = await ctx.hub.jobStart({ thread, command: "true", sandbox: { provider: pid, upload: false, gpu: gpus[gpus.length - 1] } });
            if (past.out.ok && past.id && (await ctx.hub.jobEnd(past.id, 120_000)).state === "done") throw new Error(`GPU ${gpus[gpus.length - 1]} ran past max_gpu ${gpus[0]}`);
            said.push(`GPU ${gpus[gpus.length - 1]} refused past max_gpu ${gpus[0]}`);
            const ok = await ctx.hub.jobStart({ thread, command: "echo gpu-ok", sandbox: { gpu: gpus[0], upload: false } });
            const row = ok.id ? await ctx.hub.jobEnd(ok.id, 300_000) : null;
            if (row?.state !== "done") throw new Error(`GPU ${gpus[0]} within max_gpu did not run: ${JSON.stringify(ok.out).slice(0, 200)}`);
            said.push(`GPU ${gpus[0]} routed and ran`);
          }
        } else said.push(gpus.length ? "the hub has no Allow GPUs switch" : "no GPUs declared: GPU routing skipped");
        return said.join("; ");
      } finally {
        if (Object.keys(restore).length) {
          const back = await ctx.hub.cmd("sandbox_provider.update", { provider: pid, ...restore }).catch((e) => ({ ok: false, error: String(e?.message ?? e) }));
          if (!back.ok) ctx.card.notes.push(`category 2 could not put ${pid}'s ${Object.keys(restore).join(", ")} back: ${JSON.stringify(back).slice(0, 200)}`);
        }
      }
    });
  } finally {
    await drop(ctx, sid);
  }
}
