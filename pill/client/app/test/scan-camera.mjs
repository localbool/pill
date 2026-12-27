// A camera for a page with none, put in before the page runs: `getUserMedia` answers with a canvas drawn as a camera
// would see it, for the sign-in page's scanner (`home/WebQrScanner.tsx`), its pictures (`mobile-signin-shots.mjs`) and
// its test (`web-qr-scan.test.mjs`). By the page's query:
//
//   cam=back|front       a camera facing away, or one facing the person (a laptop's says no side at all)
//   cam=denied|none|busy|odd   refused as a browser refuses it. `late`: it answers once `__cam.give()` is called.
//                        `over`: none faces away, so any other is given to the second ask
//   cams=2               one on each side. `ids=none`: the browser gives neither an id
//   leave=granted        the person allowed the camera before; left out, a browser still has to ask
//   see=<text>           what is read there, by a reader of the browser's own (`BarcodeDetector`); `see=` reads nothing, so a
//                        code in the picture stays unread. Left out: the browser has none, and the app reads the picture
//   code=<text>          the code in the picture
//
// `__cam` says what was asked for (`asked`), how many tracks are on (`live`) and how many were ever given (`given`).

import { load } from "./ts.mjs";

const { qrSvg } = await load("qr");
/** A code as Settings, Devices draws it. */
const picture = (text) => `data:image/svg+xml;base64,${Buffer.from(qrSvg(text)).toString("base64")}`;

/** `codes`: each text a page may name by its key (`code=<key>`), as the address holds no `#` of its own. */
export const camera = (codes) => `(() => {
  const q = new URLSearchParams(location.search);
  const how = q.get("cam");
  if (!how || !window.MediaDevices) return;
  const CODES = ${JSON.stringify(Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, { text: v, src: picture(v) }])))};
  const cam = (window.__cam = { asked: [], live: 0, given: 0, give: null });
  const see = q.get("see");
  if (see !== null) window.BarcodeDetector = class {
    static async getSupportedFormats() { return ["qr_code"]; }
    async detect() { if (see === "broken") throw new DOMException("Barcode detection service unavailable.", "NotSupportedError"); const c = CODES[window.__see ?? see]; return c ? [{ rawValue: c.text }] : []; }
  };
  else delete window.BarcodeDetector;
  const code = new Image();
  code.src = CODES[q.get("code") ?? "pair"].src;
  const FAULT = { denied: "NotAllowedError", none: "NotFoundError", busy: "NotReadableError", odd: "TypeError" };
  const round = (g, x, y, w, h, r, fill) => { g.fillStyle = fill; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
  // A desk at dusk with a laptop that shows the code on a white page (what the scanner's white corners are hardest to
  // see on), or, to a laptop's own camera, a phone held up that shows it on a dark one.
  const draw = (g, w, h, back, t) => {
    const s = Math.min(w, h);
    const room = g.createLinearGradient(0, 0, w, h);
    for (const [at, c] of back ? [[0, "#8d8578"], [0.5, "#6d655a"], [1, "#4b443c"]] : [[0, "#a9b0ae"], [0.55, "#8b908c"], [1, "#6c6d67"]]) room.addColorStop(at, c);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = room;
    g.fillRect(0, 0, w, h);
    g.filter = "blur(" + s / 22 + "px)";
    round(g, w * 0.66, -h * 0.1, w * 0.5, h * 0.42, s * 0.05, back ? "#b9ad99" : "#d9dcd6");
    round(g, -w * 0.1, h * 0.72, w * 1.2, h * 0.4, 0, back ? "#3d362f" : "#54564f");
    round(g, w * 0.04, h * 0.08, w * 0.13, h * 0.5, s * 0.02, back ? "#5b6b5c" : "#7b7264");
    g.filter = "none";
    g.translate(w / 2 + Math.sin(t / 900) * s * 0.004, h / 2 + Math.cos(t / 1100) * s * 0.004);
    if (back) {
      g.transform(1, 0.035, -0.05, 1, 0, 0);
      round(g, -s * 0.78, -s * 0.5, s * 1.56, s * 1.0, s * 0.03, "#1b1c1a");
      round(g, -s * 0.755, -s * 0.475, s * 1.51, s * 0.95, s * 0.012, "#f4f4f1");
      round(g, -s * 0.33, -s * 0.4, s * 0.66, s * 0.8, s * 0.03, "#e7e7e1");
      g.fillStyle = "#121311";
      g.font = "600 " + s * 0.036 + "px 'Instrument Sans', sans-serif";
      g.fillText("Pair a device", -s * 0.27, -s * 0.325);
      g.drawImage(code, -s * 0.27, -s * 0.27, s * 0.54, s * 0.54);
      g.fillStyle = "#5c5d57";
      g.font = "500 " + s * 0.024 + "px 'Instrument Sans', sans-serif";
      g.fillText("Scan with the other device", -s * 0.27, s * 0.335);
    } else {
      g.rotate(-0.05);
      round(g, -s * 0.3, -s * 0.56, s * 0.6, s * 1.2, s * 0.07, "#232421");
      round(g, -s * 0.28, -s * 0.54, s * 0.56, s * 1.16, s * 0.055, "#121311");
      g.drawImage(code, -s * 0.24, -s * 0.26, s * 0.48, s * 0.48);
      round(g, -s * 0.34, s * 0.22, s * 0.12, s * 0.5, s * 0.06, "#b98f74");
      round(g, s * 0.24, s * 0.1, s * 0.11, s * 0.09, s * 0.045, "#b98f74");
      round(g, s * 0.24, s * 0.22, s * 0.11, s * 0.09, s * 0.045, "#b98f74");
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
  };
  const stream = (back) => {
    const c = document.createElement("canvas");
    // A phone held upright gives an upright picture.
    [c.width, c.height] = back && innerHeight > innerWidth ? [720, 1280] : [1280, 720];
    const g = c.getContext("2d");
    const paint = () => draw(g, c.width, c.height, back, performance.now());
    paint();
    const tick = setInterval(paint, 80);
    const s = c.captureStream(15);
    for (const track of s.getTracks()) {
      cam.live++;
      cam.given++;
      const stop = track.stop.bind(track);
      let on = true;
      track.stop = () => { if (on) (on = false, cam.live--, clearInterval(tick)); stop(); };
      const facing = how === "front" && q.get("cams") !== "2" ? undefined : back ? "environment" : "user";
      track.getSettings = () => ({ width: c.width, height: c.height, deviceId: back ? "cam-back" : "cam-front", ...(facing ? { facingMode: facing } : {}) });
      cam.track = track;
    }
    return s;
  };
  const no = (name) => { throw new DOMException(name, name); };
  const leave = Permissions.prototype.query;
  Permissions.prototype.query = async function (of) { return of?.name === "camera" ? { state: q.get("leave") ?? "prompt" } : leave.call(this, of); };
  MediaDevices.prototype.getUserMedia = async function (want) {
    cam.asked.push(want);
    if (how === "over" && cam.asked.length === 1) no("OverconstrainedError");
    if (FAULT[how]) no(FAULT[how]);
    if (how === "late") await new Promise((r) => (cam.give = r));
    if (!code.complete) await code.decode().catch(() => {});
    const side = want.video?.facingMode;
    const back = side?.exact ? side.exact === "environment" : want.video?.deviceId?.exact ? want.video.deviceId.exact === "cam-back" : how !== "front";
    return stream(back);
  };
  MediaDevices.prototype.enumerateDevices = async () => (q.get("cams") === "2" ? ["cam-back", "cam-front"] : ["cam-back"]).map((id) => ({ kind: "videoinput", deviceId: q.get("ids") === "none" ? "" : id, label: "", groupId: "" }));
})();`;
