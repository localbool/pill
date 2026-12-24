// A stand-in pill-router that says what each of its three models takes (`input.modalities`): what a hub connected to it
// reads from `/v1/capabilities`. For multimodal-live.test.mjs and multimodal-input-shots.mjs.

import { createServer } from "node:http";

/** It up on a free port of 127.0.0.1: its `url`, and `close`. */
export const mediaRouter = () =>
  new Promise((done) => {
    const input = (modalities) => ({ modalities, limits: { inline_max_bytes: 50331648, max_parts: null } });
    const caps = {
      service: "pill-router",
      version: "0.2.0",
      auth: { data_plane_protected: false },
      grant_brokers: { antigravity: { available: false } },
      models: [
        { id: "claude-opus-5-6", wires: ["anthropic"], recommended_harnesses: ["claude-code"], input: input(["text", "image", "pdf"]) },
        { id: "gemini-4-neon", wires: ["openai_chat"], recommended_harnesses: ["opencode"], input: input(["text", "image", "pdf", "audio", "video"]) },
        { id: "gpt-6-sol", wires: ["openai_responses"], recommended_harnesses: ["codex"], input: input(["text", "image"]) },
      ],
    };
    const server = createServer((req, res) => {
      const ok = req.url === "/v1/capabilities";
      res.writeHead(ok ? 200 : 404, { "content-type": "application/json" });
      res.end(ok ? JSON.stringify(caps) : "{}");
    });
    server.listen(0, "127.0.0.1", () => done({ url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() }));
  });
