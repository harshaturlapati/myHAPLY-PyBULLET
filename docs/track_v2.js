/* Haply lab - path-tracking experiment portal (docs/track.html).
 *
 * The task: follow a profile with the handle - a straight line, a sine wave or a circle, lying in one of four planes.
 * The haptic guidance is a "tube" around the path (engine v2, scenario "path", libs/myHAPLY_SCENARIOS_v2.h): inside the
 * free band (radius w) there is no force; outside it a wall pushes the handle back towards the nearest point of the
 * path, F = k (d - w) + b (speed away from the path), capped at the force limit and faded out beyond the capture
 * distance. The guidance level (0-100 %) scales k and b, so a session can start with no guidance at all and add it
 * step by step. Every trial is a 1 kHz recording; its numbers (RMS error, time, ...) are saved as the recording's notes.
 *
 * Same two modes as the console (app_v2.js), with the same safety plumbing, copied rather than shared so that this
 * page can never break the console:
 *   LIVE       served by lab/haply_lab_v2.py with engine v2: real device, recordings, notes, the lab TV
 *   SIMULATOR  any static copy: a twin of the engine's path force in JavaScript, and an optional virtual participant
 *
 * ?view=tv is the big-screen layout (opened with the watch-only key): 3D, top and side views, the error, the force,
 * and the results of the participant being tested.
 *
 * v2 (2026-12-02): the participant's own directions. Before the session the participant moves the handle away from
 * themselves, towards themselves, to their right and to their left ("Set my directions", card 0). From that the page
 * builds their frame (right, away, up) and uses it everywhere: the views are drawn in it (top view: right is right,
 * away is up), and the planes of the profile ("flat", "upright, facing you", ...) are meant as the participant sits
 * (the engine gets the combined rotation as its rpy, so the engine is unchanged). The frame is kept in this browser
 * and saved with every trial (directions, dir_right, dir_away, dir_up: unit vectors in device coordinates).
 * ?frame=9 numbers (the rotation, by rows) gives the TV view the same frame.
 */
(() => {
"use strict";

// =========================================================================================== utilities
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const store = {          // the same prefix as the console: the lab key and the name are shared with it
  get(k, d) { try { const v = localStorage.getItem("myhaply." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("myhaply." + k, JSON.stringify(v)); } catch {} },
};
const fmt = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const norm3 = a => Math.hypot(a[0], a[1], a[2]);
const vec3 = v => (Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) ? v : null);
const num = v => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pad2 = n => String(n).padStart(2, "0");
const f5 = v => (+v).toFixed(5);
const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000;

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return e;
}
function svg(tag, attrs = {}, ...kids) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) e.setAttribute(k, v);
  }
  kids.flat().forEach(k => k && e.append(k));
  return e;
}

let toastTimer, toastHoldUntil = 0;
function toast(text, kind = "info", hold = 0) {
  if (VIEW_TV) return;
  if (hold) toastHoldUntil = performance.now() + hold;
  let t = $(".toast");
  if (!t) { t = h("div", { class: "toast", role: "status" }); document.body.append(t); }
  t.textContent = text;
  t.style.borderLeftColor = kind === "bad" ? css("--critical") : kind === "good" ? css("--good") : css("--accent");
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), kind === "bad" ? 6500 : 4500);
}
function status(kind, text) {
  const icon = { good: "✓", warn: "!", bad: "×", info: "i" }[kind] || "i";
  return h("div", { class: "status " + kind }, h("span", { class: "ic", "aria-hidden": "true", text: icon }), h("div", {}, text));
}
function modal(title, body, buttons) {
  return new Promise(resolve => {
    const bg = h("div", { class: "modal-bg" });
    const box = h("div", { class: "modal", role: "dialog", "aria-modal": "true" }, h("h3", { text: title }), body);
    const row = h("div", { class: "row", style: "justify-content:flex-end;margin-top:14px" });
    buttons.forEach(b => row.append(h("button", { class: "btn " + (b.cls || ""), type: "button", onclick: () => {
      if (b.check && !b.check()) return;
      bg.remove(); resolve(b.value);
    } }, b.label)));
    box.append(row); bg.append(box); document.body.append(bg);
    const first = box.querySelector("input,textarea,button"); if (first) first.focus();
  });
}
function download(name, text, type = "text/csv") {
  const a = h("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a); a.click(); a.remove();
}

// =========================================================================================== frames and the path
// Twin of libs/myHAPLY_SCENARIOS_v2.h
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
function R_from_rpy([r, p, y]) {          // R = Rz(yaw) Ry(pitch) Rx(roll), returned as rows
  const cr = Math.cos(r), sr = Math.sin(r), cp = Math.cos(p), sp = Math.sin(p), cy = Math.cos(y), sy = Math.sin(y);
  return [[cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
          [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
          [-sp, cp * sr, cp * cr]];
}
const mul = (R, a) => [0, 1, 2].map(i => R[i][0] * a[0] + R[i][1] * a[1] + R[i][2] * a[2]);
const mulT = (R, a) => [0, 1, 2].map(i => R[0][i] * a[0] + R[1][i] * a[1] + R[2][i] * a[2]);
const wrapPi = a => { let r = a % (2 * Math.PI); if (r > Math.PI) r -= 2 * Math.PI; else if (r <= -Math.PI) r += 2 * Math.PI; return r; };

const PATH_PTS = 361, PATH_WINDOW = 16, PATH_FADE = 0.01, PATH_HYST = 0.0005, PATH_BLEND = 0.05, PATH_DAMP_IN = 0.002, PATH_TURN_COS = 0.99939083;
// The curve in the target frame (centred on x_d, turned by rpy): line (-a/2,0,0)-(a/2,0,0); sine x = -a/2 + a u,
// y = b sin(2 pi c u); circle of radius a, closed. s[i] is the arc length up to point i.
function buildPath(shape, a, b, c) {
  const pts = [];
  if (shape === "line") pts.push([-a / 2, 0, 0], [a / 2, 0, 0]);
  else {
    for (let i = 0; i < PATH_PTS; i++) {
      const u = i / (PATH_PTS - 1);
      pts.push(shape === "sine" ? [-a / 2 + a * u, b * Math.sin(2 * Math.PI * c * u), 0] : [a * Math.cos(2 * Math.PI * u), a * Math.sin(2 * Math.PI * u), 0]);
    }
    if (shape === "circle") pts[PATH_PTS - 1] = pts[0].slice();
  }
  const s = [0];
  for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + dist(pts[i], pts[i - 1]));
  return { shape, a, b, c, pts, s, length: s[s.length - 1], closed: shape === "circle" };
}
// Closest point of the curve to q (target frame). seg >= 0: only the PATH_WINDOW segments on each side of it (the
// "branch" the force followed last millisecond); seg < 0: the whole curve (the true closest point, the error).
function closestOnPath(path, q, seg) {
  const best = { c: [0, 0, 0], d: Infinity, s: 0, seg: -1 }, pts = path.pts, nseg = pts.length - 1;
  let bestD2 = Infinity;
  const test = i => {
    const A = pts[i], AB = sub(pts[i + 1], A), L2 = dot(AB, AB);
    const t = L2 > 0 ? clamp(dot(sub(q, A), AB) / L2, 0, 1) : 0;
    const c = add(A, scale(AB, t)), dq = sub(q, c), d2 = dot(dq, dq);
    if (d2 < bestD2) { bestD2 = d2; best.c = c; best.s = path.s[i] + t * Math.sqrt(L2); best.seg = i; }
  };
  if (seg >= 0 && seg < nseg) {
    for (let k = -PATH_WINDOW; k <= PATH_WINDOW; k++) {
      let i = seg + k;
      if (path.closed) i = ((i % nseg) + nseg) % nseg;
      else if (i < 0 || i >= nseg) continue;
      test(i);
    }
  } else for (let i = 0; i < nseg; i++) test(i);
  if (best.seg >= 0) best.d = Math.sqrt(bestD2);
  return best;
}
function pathPointAt(path, s) {                // the point at arc length s (target frame)
  const S = path.s, L = path.length;
  s = path.closed ? ((s % L) + L) % L : clamp(s, 0, L);
  let lo = 0, hi = S.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= s) lo = mid; else hi = mid; }
  const t = S[hi] > S[lo] ? (s - S[lo]) / (S[hi] - S[lo]) : 0;
  return add(path.pts[lo], scale(sub(path.pts[hi], path.pts[lo]), t));
}

// =========================================================================================== page settings
const SHAPES = { line: "Straight line", sine: "Sine wave", circle: "Circle" };
// The planes, in the participant's frame (x = their right, y = away from them, z = up): see "the participant's directions"
const PLANES = { xy: { label: "flat (like the table)", rpy: [0, 0, 0] }, xz: { label: "upright, facing you", rpy: [90, 0, 0] },
  yz: { label: "upright, sideways (away from you)", rpy: [90, 0, 90] }, tilt: { label: "tilted 45° (far side up)", rpy: [45, 0, 0] } };
// inside the engine's own limits (lab/engine/haply_lab_engine_v2.cpp), in the page's units (mm, N/m, N s/m, N, s)
const RANGE = { len: [10, 200], amp: [0, 40], cyc: [0.25, 4], rad: [5, 80], k: [0, 1000], b: [0, 10], w: [0, 15], cap: [5, 40],
  fmax: [0.5, 4], level: [0, 100], per: [1, 10], limit: [10, 180] };
const P_DEFAULT = { shape: "sine", len: 100, amp: 20, cyc: 1.5, rad: 40, plane: "xy", xd: [0, 0, 0],
  k: 500, b: 2, w: 3, cap: 20, fmax: 3, level: 0,
  pid: "P01", levels: "0, 25, 50, 75, 100", per: 3, order: "up", washout: false, limit: 60, autoNext: false, pilot: true };
const cleanPid = s => String(s || "").replace(/[^A-Za-z0-9-]/g, "").slice(0, 12);
function sanitize(p) {
  const o = Object.assign({}, P_DEFAULT);
  if (p && typeof p === "object") for (const k of Object.keys(P_DEFAULT)) if (p[k] !== undefined) o[k] = p[k];
  for (const [k, [lo, hi]] of Object.entries(RANGE)) o[k] = Number.isFinite(+o[k]) && o[k] !== "" ? clamp(+o[k], lo, hi) : P_DEFAULT[k];
  if (!SHAPES[o.shape]) o.shape = P_DEFAULT.shape;
  if (!PLANES[o.plane]) o.plane = P_DEFAULT.plane;
  o.xd = vec3(o.xd) ? o.xd.map(v => clamp(v, -0.3, 0.3)) : [0, 0, 0];
  o.per = Math.round(o.per);
  o.pid = cleanPid(o.pid);
  o.levels = typeof o.levels === "string" ? o.levels.slice(0, 80) : P_DEFAULT.levels;
  o.order = o.order === "random" ? "random" : "up";
  ["washout", "autoNext", "pilot"].forEach(k => (o[k] = !!o[k]));
  return o;
}
let P = sanitize(store.get("track.P", {}));
const capMm = () => Math.max(P.cap, P.w + 5);          // full force must reach past the free band
function pathArgs() {                                  // the engine's a, b, c (m, m, cycles)
  if (P.shape === "circle") return [P.rad / 1000, 0, 0];
  if (P.shape === "sine") return [P.len / 1000, P.amp / 1000, P.cyc];
  return [P.len / 1000, 0, 0];
}
const gainAt = level => ({ k: Math.round(P.k * level / 100), b: r2(P.b * level / 100) });
function parseLevels(text) {
  const parts = String(text).split(/[\s,;]+/).filter(Boolean), out = [];
  for (const t of parts) { const v = +t; if (!Number.isFinite(v) || v < 0 || v > 100) return null; if (!out.includes(Math.round(v))) out.push(Math.round(v)); }
  return out.length ? out.sort((a, b) => a - b) : null;
}
const mmS = v => String(r1(v * 1000));
function profileText(shape, a, b, c) {               // metres
  if (shape === "line") return `straight line, ${mmS(a)} mm`;
  if (shape === "sine") return `sine wave, ${mmS(a)} mm long, ±${mmS(Math.abs(b))} mm, ${r2(c)} cycles`;
  return `circle, radius ${mmS(a)} mm`;
}

// =========================================================================================== the participant's directions
// The device has its own x, y, z, which need not match how the participant sits. "Set my directions" records the
// participant's middle and where they push away, pull towards, and go right and left; from that the page builds their
// frame: right (x), away from them (y), up (z). Up stays the device's own up (its z: the device stands on the table),
// so "flat" stays level even if the hand rose a little while moving; only the heading comes from the moves (the
// away-towards line and the right-left line turned by 90°, averaged). The views are drawn in this frame, and the
// planes of the profile are taken in it: the engine gets R = R_frame · R_plane as its rpy.
const I3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const n = norm3(a); return n > 1e-9 ? scale(a, 1 / n) : null; };
const matMul = (A, B) => [0, 1, 2].map(i => [0, 1, 2].map(j => A[i][0] * B[0][j] + A[i][1] * B[1][j] + A[i][2] * B[2][j]));
function rpy_from_R(R) {                   // the inverse of R_from_rpy (radians); at pitch ±90° the roll is taken as 0
  const sp = clamp(-R[2][0], -1, 1), p = Math.asin(sp);
  if (Math.abs(sp) > 0.99999) return [0, p, Math.atan2(-R[0][1], R[1][1])];
  return [Math.atan2(R[2][1], R[2][2]), p, Math.atan2(R[1][0], R[0][0])];
}
// A frame: R by rows, whose columns are the participant's right, away and up in device coordinates; c: their middle.
function sanitizeFrame(f) {
  if (!f || !Array.isArray(f.R) || f.R.length !== 3 || !f.R.every(r => vec3(r))) return null;
  const R = f.R, cols = [0, 1, 2].map(j => [R[0][j], R[1][j], R[2][j]]);
  const ok = cols.every(c => Math.abs(norm3(c) - 1) < 1e-3) && Math.abs(dot(cols[0], cols[1])) < 1e-3 &&
    Math.abs(dot(cols[1], cols[2])) < 1e-3 && Math.abs(dot(cols[0], cols[2])) < 1e-3 && dot(cross(cols[0], cols[1]), cols[2]) > 0.999;
  return ok ? { R: R.map(r => r.slice()), c: vec3(f.c) ? f.c.slice() : null, at: String(f.at || ""), by: String(f.by || "").slice(0, 40) } : null;
}
function frameFromUrl() {                  // ?frame=9 numbers (R by rows), for the TV view
  const t = params.get("frame");
  if (!t) return null;
  const v = t.split(",").map(Number);
  return v.length === 9 && v.every(Number.isFinite) ? sanitizeFrame({ R: [v.slice(0, 3), v.slice(3, 6), v.slice(6, 9)] }) : null;
}
let FR = null;                             // the participant's frame, or null: the device's own axes (set at start-up)
const Rp = () => (FR ? FR.R : I3);
const toP = p => mulT(Rp(), p);            // device -> participant coordinates (a rotation about the device origin)
const fromP = q => mul(Rp(), q);
const frameParam = () => (FR ? "&frame=" + FR.R.flat().map(v => v.toFixed(5)).join(",") : "");
const planeR = key => matMul(Rp(), R_from_rpy(PLANES[key].rpy.map(rad)));
const planeRpy = key => rpy_from_R(planeR(key));          // what the engine gets as rpy (radians)
function planeText(rpyRad) {
  const R = R_from_rpy(rpyRad), same = (A, B) => A.every((r, i) => r.every((v, j) => Math.abs(v - B[i][j]) < 0.02));
  for (const [k, p] of Object.entries(PLANES)) if (same(R, planeR(k))) return p.label;
  for (const p of Object.values(PLANES)) if (same(R, R_from_rpy(p.rpy.map(rad)))) return p.label + " (device axes)";
  return "turned " + rpyRad.map(v => Math.round(deg(v)) + "°").join(" / ");
}
const AX_WORDS = () => (FR ? ["right", "away", "up"] : ["x", "y", "z"]);
function viewLabel(ax) {                   // e.g. "Top view (right →, away ↑)"
  const w = AX_WORDS(), name = ax[0] === 0 && ax[1] === 1 ? "Top view" : ax[0] === 0 && FR ? "Front view" : "Side view";
  return `${name} (${w[ax[0]]} →, ${w[ax[1]]} ↑)`;
}
function sideAxes(G) {                     // the second 2D view: facing the participant, or from the side for a sideways profile
  if (!G) return [0, 2];
  const n = toP([G.R[0][2], G.R[1][2], G.R[2][2]]);      // the profile's normal, in the participant's frame
  return Math.abs(n[0]) > 0.7 ? [1, 2] : [0, 2];
}

// The step that sets the directions. It follows the handle: a position is taken once the handle has been held still
// for a moment (and, after the middle, far enough from it and on the right side).
const DIR_STEPS = [
  { id: "mid", title: "Middle", text: "Hold the handle where it is comfortable, in the middle of your reach, and keep it still." },
  { id: "fwd", title: "Away", text: "Push the handle straight AWAY from you, about 5 cm, and hold it there." },
  { id: "back", title: "Towards you", text: "Now pull it straight TOWARDS you, about 5 cm past the middle, and hold it there." },
  { id: "right", title: "Right", text: "Now move it to your RIGHT, about 5 cm from the middle, and hold it there." },
  { id: "left", title: "Left", text: "Now move it to your LEFT, about 5 cm from the middle, and hold it there." },
];
const DIR_REACH = 0.035, DIR_STILL = 0.003, DIR_HOLD_MID = 1.0, DIR_HOLD = 0.6;     // m, m, s, s
const DW = { on: false, step: 0, pts: {}, hist: [], msg: null, why: "", still: false, reach: 0, lastR: 0 };
async function startDirections() {
  const s = app.S || {};
  if (T.phase !== "idle") { toast("Finish or abort the trial first.", "bad"); return; }
  if (app.mode === "needkey") { toast("This page needs the lab key.", "bad"); return; }
  if (!s.cal || !vec3(s.x)) { toast("There is no handle position yet (is the device calibrated?).", "bad"); return; }
  if (s.on) {                              // the handle must move freely: no wall pulling it back to the path
    if (!inControl()) { toast("Forces are on: the person driving the device must switch them off first.", "bad"); return; }
    app._routineOff = true;
    if (!(await send("forces 0"))) { app._routineOff = false; toast("Forces could not be switched off, so the directions were not started.", "bad"); return; }
  }
  Object.assign(DW, { on: true, step: 0, pts: {}, hist: [], msg: null, why: "", still: false, reach: 0 });
  renderControls(); renderDirections();
}
function cancelDirections() { DW.on = false; DW.msg = null; renderControls(); renderDirections(); }
function dirTick(s) {                      // on every state
  if (!DW.on || !s.cal || !vec3(s.x)) return;
  const now = performance.now() / 1000, st = DIR_STEPS[DW.step], hold = st.id === "mid" ? DIR_HOLD_MID : DIR_HOLD;
  DW.hist.push([now, s.x.slice()]);
  while (DW.hist.length && DW.hist[0][0] < now - 2) DW.hist.shift();
  const long = DW.hist.length > 1 && DW.hist[0][0] <= now - hold;
  DW.still = long && DW.hist.every(([t, p]) => t < now - hold || dist(p, s.x) < DIR_STILL);
  let ok = DW.still;
  DW.why = "";
  if (st.id !== "mid") {
    const c = DW.pts.mid, d = sub(s.x, c), r = norm3(d);
    DW.reach = r;
    if (r < DIR_REACH) ok = false;
    else if (st.id === "back" && dot(d, sub(DW.pts.fwd, c)) > 0) { ok = false; DW.why = "That is on the “away” side: pull it towards you, past the middle."; }
    else if (st.id === "right" || st.id === "left") {
      const f = unit(sub(DW.pts.fwd, DW.pts.back));
      if (f && Math.abs(dot(f, d)) / r > 0.7) { ok = false; DW.why = "That is mostly away from you or towards you: move it sideways."; }
      else if (st.id === "left" && dot(d, sub(DW.pts.right, c)) > 0) { ok = false; DW.why = "That is on your right side: move it to your left."; }
    }
  }
  if (ok) {
    DW.pts[st.id] = s.x.slice(); DW.hist = []; DW.reach = 0;
    if (DW.step + 1 < DIR_STEPS.length) DW.step++;
    else { finishDirections(); return; }
  }
  renderDirections(true);
}
function finishDirections() {
  const p = DW.pts, UP = [0, 0, 1], flat = v => [v[0], v[1], 0];
  const f3 = sub(p.fwd, p.back), r3v = sub(p.right, p.left);
  DW.on = false;
  const again = text => { DW.msg = { text, cls: "bad" }; renderControls(); renderDirections(); };
  // along the table: the up-down part of each move is left out (up is the device's own up)
  const f = unit(flat(f3)), r0 = unit(flat(r3v));
  if (!f || !r0 || norm3(flat(f3)) < 0.03 || norm3(flat(r3v)) < 0.03) {
    again("The moves were too short along the table (or mostly up and down). Press “Set my directions” and try again, sliding the handle about 5 cm each way, level with the table.");
    return;
  }
  const dotFR = dot(f, r0), angle = Math.round(deg(Math.acos(clamp(dotFR, -1, 1))));
  if (dot(cross(r0, f), UP) < 0) {          // "right" came out on the left of "away" (seen from above): a mirrored frame
    again("Your “right” came out on the left-hand side of “away” (seen from above). Press “Set my directions” and try again: away = push away from your body, right = towards your right hand.");
    return;
  }
  if (Math.abs(dotFR) > 0.5) { again(`“Away” and “right” came out only ${angle}° apart (they should be about 90°). Press “Set my directions” and try again, moving straight each time.`); return; }
  // the heading: the away line and the right line turned by 90° (up × right = away), averaged
  const away = unit(add(f, cross(UP, r0))), right = cross(away, UP);
  FR = sanitizeFrame({ R: [0, 1, 2].map(i => [right[i], away[i], UP[i]]), c: p.mid, at: new Date().toISOString(), by: myName() });
  if (!FR) { again("The directions could not be worked out. Press “Set my directions” and try again."); return; }
  store.set("track.frame", FR);
  cam.az = CAM0.az; cam.el = CAM0.el;
  DW.msg = { cls: "go", text: `Done: the views now show your directions (in the top view, right is right and away from you is up; up is the device's own up). ` +
    `“Away” and “right” were ${angle}° apart.` + " The path is now centred on your middle." };
  setP("xd", p.mid.map(v => clamp(r3(v), -0.3, 0.3)));     // the path goes to the participant's middle
  updateFrameUI();
}
function resetDirections() {
  FR = null; store.set("track.frame", null); DW.on = false;
  DW.msg = { text: "The views and planes use the device's own x, y and z again.", cls: "" };
  updateFrameUI(); pushParams();
}
function renderDirections(light) {
  if (VIEW_TV) return;
  const now = performance.now();
  if (light && now - DW.lastR < 100) return;
  DW.lastR = now;
  const box = $("#dir-wizard");
  if (DW.on) {
    const st = DIR_STEPS[DW.step];
    const info = st.id === "mid" ? (DW.still ? "holding still… ✓" : "keep it still") :
      `${Math.round(DW.reach * 1000)} mm from the middle (needs ${Math.round(DIR_REACH * 1000)})` + (DW.why ? " · " + DW.why : DW.reach >= DIR_REACH ? " · hold it there…" : "");
    box.classList.remove("hidden");
    box.replaceChildren(
      h("h3", { text: "Set your directions" }),
      h("div", { class: "dir-steps" }, ...DIR_STEPS.map((x, i) => h("span", { class: i < DW.step ? "done" : i === DW.step ? "now" : "", text: (i < DW.step ? "✓ " : "") + x.title }))),
      h("div", { class: "dir-big", text: st.text }),
      h("div", { class: "note", text: info }),
      h("div", { class: "row", style: "margin-top:8px" }, h("button", { class: "btn", type: "button", onclick: cancelDirections }, "Cancel")));
  } else if (DW.msg) {
    box.classList.remove("hidden");
    box.replaceChildren(h("h3", { text: "Your directions" }), h("div", { class: "trial-msg dir-done " + (DW.msg.cls || ""), text: DW.msg.text }),
      h("div", { class: "row" }, h("button", { class: "btn", type: "button", onclick: () => { DW.msg = null; renderDirections(); } }, "OK")));
  } else box.classList.add("hidden");
}
function updateFrameUI() {
  if (VIEW_TV) return;
  const at = FR && FR.at ? new Date(FR.at) : null;
  $("#dir-status").textContent = FR ? `Set${FR.by ? " by " + FR.by : ""}${at && !isNaN(at) ? " at " + at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ""}: the views show the participant's right, away and up, and the planes below are as they sit.`
    : "Not set: the views and planes use the device's own x, y and z, which may not match how the participant sits. Set them before the first trial.";
  $("#dir-status").className = "note" + (FR ? "" : " warn");
  const viewKey = app.hello && app.hello.view_key;
  $("#lnk-tv").href = (live() ? `track_v2.html?key=${encodeURIComponent(viewKey || KEY())}&view=tv` : "track_v2.html?view=tv") + frameParam();
  renderControls(); renderDirections();
}

// The commands that make the engine run this page's path with the given guidance level.
function scenarioCommands(level) {
  const [a, b, c] = pathArgs(), g = gainAt(level), rpy = planeRpy(P.plane);      // radians, in the participant's frame
  return ["set kind path", `set path ${P.shape} ${f5(a)} ${f5(b)} ${f5(c)}`, `set band ${f5(P.w / 1000)} ${f5(capMm() / 1000)}`,
    `set xd ${P.xd.map(f5).join(" ")}`, `set rpy ${rpy.map(f5).join(" ")}`,
    `set k ${g.k} ${g.k} ${g.k}`, `set b ${g.b} ${g.b} ${g.b}`, `set fmax ${P.fmax}`];
}

// =========================================================================================== local simulator
// Twin of lab/engine/haply_lab_engine_v2.cpp (simulator mode), path scenario only: the same commands, the same rate
// limits, and the same force pipeline every 1 ms: F = path force -> capped at the force limit -> times the fade-in.
const K_JUMP = 100, B_JUMP = 3, BAND_RATE = 0.02, BAND_JUMP = 0.001, KINDS = ["free", "impedance", "wall", "custom", "path"];
class LocalSim {
  constructor() {
    this.t0 = performance.now() / 1000; this.tl = 0;
    this.x = [0, 0, 0]; this.v = [0, 0, 0]; this.F = [0, 0, 0]; this.e = [0, 0, 0];
    this.hand = [0, 0, 0]; this.handTgt = [0, 0, 0]; this.pilot = null;
    this.kind = "free"; this.path = buildPath("line", 0.1, 0, 0); this.s = 0; this.d = 0; this.resetTracking();
    this.now = { xd: [0, 0, 0], rpy: [0, 0, 0], k: [0, 0, 0], b: [0, 0, 0], w: 0.003, cap: 0.02 };
    this.tgt = { xd: [0, 0, 0], rpy: [0, 0, 0], k: [0, 0, 0], b: [0, 0, 0], w: 0.003, cap: 0.02 };
    this.fmax = 2; this.fmaxNow = 2; this.on = false; this.ramp = 0;
    this.msg = "simulator: drag in the top or side view to move the virtual hand"; this.msg_id = 1;
    this.rec = null; this.recs = []; this.lastFile = "";
  }
  setMsg(m) { this.msg = m; this.msg_id++; }
  resetTracking() { this.seg = -1; this.blendT0 = -1; this.blendU0 = [0, 0, 0]; this.lastF = [0, 0, 0]; this.lastT = -1; }
  // The path force in the target frame (twin of force(), Kind::Path, in libs/myHAPLY_SCENARIOS_v2.h): cursor q and
  // velocity u in the target frame, S = the parameters now (k, b, w, cap, fsat = the force limit), t in s.
  // Sets this.e, this.s and this.d.
  pathForce(q, u, S, t) {
    if (!q.every(Number.isFinite) || !u.every(Number.isFinite)) { this.resetTracking(); return [0, 0, 0]; }
    const reach = S.cap + PATH_FADE;
    const g = closestOnPath(this.path, q, -1);                 // the true closest point: the recorded error
    let hb = g, switched = false;                              // the branch the force follows
    if (this.seg >= 0) { const l = closestOnPath(this.path, q, this.seg); if (l.seg >= 0 && l.d <= g.d + PATH_HYST) hb = l; else switched = true; }
    this.seg = hb.d <= reach ? hb.seg : -1;
    this.e = sub(g.c, q); this.s = hb.s; this.d = g.d;
    let f = [0, 0, 0];
    const pen = hb.d - S.w;
    if (hb.d > 1e-9 && pen > 0 && S.cap > S.w) {
      const nrm = scale(sub(q, hb.c), 1 / hb.d);
      const spring = S.k[0] * (Math.min(hb.d, S.cap) - S.w), damper = Math.min(1, pen / PATH_DAMP_IN) * S.b[0] * dot(nrm, u);
      f = scale(nrm, -clamp((reach - hb.d) / PATH_FADE, 0, 1) * Math.min(S.fsat ?? Infinity, Math.max(0, spring + damper)));
    }
    const nf = norm3(f), nl = norm3(this.lastF), turned = nf > 1e-3 && nl > 1e-3 && dot(f, this.lastF) < PATH_TURN_COS * nf * nl;
    if ((switched || turned) && nl > 1e-3 && this.lastT >= 0 && this.lastT <= t) { this.blendT0 = this.lastT; this.blendU0 = scale(this.lastF, 1 / nl); }
    if (this.blendT0 >= 0) {                                   // blend the direction only: the size stays this cycle's own
      const al = (t - this.blendT0) / PATH_BLEND;
      if (al >= 0 && al < 1) { if (nf > 0) f = scale(add(this.blendU0, scale(sub(scale(f, 1 / nf), this.blendU0), al)), nf); }
      else this.blendT0 = -1;
    }
    if (!f.every(Number.isFinite)) f = [0, 0, 0];
    this.lastF = f; this.lastT = t;
    return f;
  }
  handle(c) {
    const p = c.split(" ");
    if (p[0] === "forces") {
      const on = p[1] === "1";
      if (on && !this.on) { this.ramp = 0; this.setMsg("forces ON (fading in over 1 s)"); }
      if (!on && this.on) this.setMsg("forces off");
      this.on = on;
    } else if (p[0] === "set") {
      const what = p[1];
      if (what === "kind") {
        if (!KINDS.includes(p[2])) { this.setMsg(`unknown scenario '${p[2]}'`); return; }
        if (this.kind !== p[2]) { this.kind = p[2]; this.resetTracking(); this.ramp = 0; this.setMsg("scenario: " + p[2]); }
      } else if (what === "fmax") {
        const f = +p[2];
        if (!Number.isFinite(f)) { this.setMsg("'set fmax' needs a number"); return; }
        this.fmax = clamp(f, 0, 4);
        if (this.fmax < this.fmaxNow) this.fmaxNow = this.fmax;
      } else if (what === "path") {
        const shape = p[2];
        let [a, b, cc] = p.slice(3, 6).map(Number);
        if (!SHAPES[shape]) { this.setMsg("'set path' needs line, sine or circle"); return; }
        if (p.length < 6 || ![a, b, cc].every(Number.isFinite)) { this.setMsg("'set path' needs a shape and three numbers"); return; }
        if (shape === "circle") { a = clamp(a, 0.005, 0.08); b = cc = 0; }
        else { a = clamp(a, 0.01, 0.2); if (shape === "sine") { b = clamp(b, -0.04, 0.04); cc = clamp(cc, 0.25, 4); } else b = cc = 0; }
        const o = this.path;
        if (o.shape === shape && o.a === a && o.b === b && o.c === cc) return;
        this.path = buildPath(shape, a, b, cc); this.resetTracking();
        const fade = this.on && this.kind === "path";
        if (fade) this.ramp = 0;
        this.setMsg("path: " + shape + (fade ? " (forces fade in again)" : ""));
      } else if (what === "band") {
        const [w, cap] = p.slice(2, 4).map(Number);
        if (p.length < 4 || ![w, cap].every(Number.isFinite)) { this.setMsg("'set band' needs two numbers"); return; }
        const w2 = clamp(w, 0, 0.02), cap2 = clamp(cap, 0.005, 0.04);
        if (this.on && this.kind === "path" && (Math.abs(w2 - this.tgt.w) > BAND_JUMP || Math.abs(cap2 - this.tgt.cap) > BAND_JUMP)) {
          this.ramp = 0; this.setMsg("big change in the tube: forces fade in again");
        }
        this.tgt.w = w2; this.tgt.cap = cap2;
      } else {
        const v = p.slice(2, 5).map(Number);
        if (v.length !== 3 || !v.every(Number.isFinite)) { this.setMsg(`'set ${what}' needs three numbers`); return; }
        if (what === "xd") this.tgt.xd = v.map(a => clamp(a, -0.3, 0.3));
        else if (what === "rpy") this.tgt.rpy = v.map(wrapPi);
        else if (what === "k" || what === "b") {
          const next = v.map(a => clamp(a, 0, what === "k" ? 1000 : 15));
          if (this.on && Math.max(...next.map((a, i) => Math.abs(a - this.tgt[what][i]))) > (what === "k" ? K_JUMP : B_JUMP)) {
            this.ramp = 0; this.setMsg(`big change in ${what}: forces fade in again`);
          }
          this.tgt[what] = next;
        } else this.setMsg(`unknown parameter '${what}'`);
      }
    } else if (p[0] === "rec") {
      if (p[1] === "start" && !this.rec) {
        this.rec = { label: (p.slice(2).join("_") || "experiment").replace(/[^\w-]/g, "").slice(0, 60), rows: [], t0: this.tl, header: this.comment() };
        this.setMsg("recording '" + this.rec.label + "'");
      } else if (p[1] === "stop" && this.rec) {
        const d = new Date();
        const name = `${d.getFullYear()}_${pad2(d.getMonth() + 1)}_${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}__${this.rec.label}.csv`;
        this.recs.unshift({ name, csv: this.toCSV(this.rec) });
        this.recs.slice(3).forEach(r => (r.csv = null));        // keep the memory small: only the last three files
        this.lastFile = name; this.rec = null; this.setMsg("recording saved: " + name);
      }
    } else if (p[0] === "sim") {
      const t = p.slice(1, 4).map(Number);
      if (t.length === 3 && t.every(Number.isFinite)) this.handTgt = t.map(v => clamp(v, -0.3, 0.3));
    }
  }
  comment() {
    const f = a => "[" + a.map(v => v.toFixed(6)).join(",") + "]", P0 = this.path;
    return `# myHAPLY lab recording, BROWSER SIMULATOR, 1000 Hz\n# scenario: kind=${this.kind} xd=${f(this.tgt.xd)} rpy=${f(this.tgt.rpy)} k=${f(this.tgt.k)} b=${f(this.tgt.b)} fmax=${this.fmax}\n` +
      (this.kind === "path" ? `# path: shape=${P0.shape} a=${P0.a} b=${P0.b} c=${P0.c} length=${P0.length.toFixed(6)} w=${this.tgt.w} cap=${this.tgt.cap}\n` : "");
  }
  toCSV(rec) {
    const L = ["Robot NAME:BrowserSimulator", rec.header.trimEnd(), "Time(ms),Time(s),Unix_epoch(ns),X,Y,Z,VX,VY,VZ,f1,f2,f3,e1,e2,e3,ramp,loop_us,Index"];
    rec.rows.forEach((r, i) => L.push([(r[0] * 1000).toFixed(3), r[0].toFixed(6), 0, ...r.slice(1).map(v => +v.toFixed(7)), 0, i].join(",")));
    return L.join("\n") + "\n";
  }
  step() {
    const now = performance.now() / 1000 - this.t0;
    let n = Math.min(1000, Math.round((now - this.tl) * 1000));
    if (now - this.tl > 1) this.tl = now - 1;                // after a long pause, skip ahead instead of catching up
    const dt = 0.001;
    const mv = (cur, tgt, m) => { const d = sub(tgt, cur), L = norm3(d); return L <= m ? tgt.slice() : add(cur, scale(d, m / L)); };
    const each = (cur, tgt, m) => cur.map((c, i) => c + clamp(tgt[i] - c, -m, m));
    const one = (c, t, m) => c + clamp(t - c, -m, m);
    const handSpeed = this.pilot ? 0.15 : 0.5;
    while (n-- > 0) {
      this.tl += dt;
      if (this.pilot && Math.round(this.tl * 1000) % 10 === 0) { const g = this.pilot(this.tl); if (g) this.handTgt = g; }
      const S = this.now, T0 = this.tgt;
      S.xd = mv(S.xd, T0.xd, 0.1 * dt); S.k = each(S.k, T0.k, 2000 * dt); S.b = each(S.b, T0.b, 30 * dt); S.rpy = each(S.rpy, T0.rpy, dt);
      S.w = one(S.w, T0.w, BAND_RATE * dt); S.cap = one(S.cap, T0.cap, BAND_RATE * dt);
      this.fmaxNow = this.fmax < this.fmaxNow ? this.fmax : Math.min(this.fmax, this.fmaxNow + 2 * dt);
      const R = R_from_rpy(S.rpy);
      let Feq = [0, 0, 0];
      S.fsat = this.fmaxNow;
      if (this.kind === "path") Feq = mul(R, this.pathForce(mulT(R, sub(this.x, S.xd)), mulT(R, this.v), S, this.tl));
      else { this.e = mulT(R, sub(S.xd, this.x)); this.s = 0; this.d = 0; }
      let F = [0, 0, 0];
      if (this.on) {
        this.ramp = Math.min(1, this.ramp + dt);
        F = Feq.slice(); const m = norm3(F);                       // cap first, fade second (like the engine)
        if (!Number.isFinite(m)) F = [0, 0, 0]; else if (m > this.fmaxNow) F = scale(F, this.fmaxNow / m);
        F = scale(F, this.ramp);
      } else this.ramp = 0;
      this.hand = mv(this.hand, this.handTgt, handSpeed * dt);
      // the hand holds the handle through a spring and a damper (150 N/m, 6 N s/m); the handle has 0.15 kg
      const a = [0, 1, 2].map(i => (150 * (this.hand[i] - this.x[i]) - 6 * this.v[i] + F[i]) / 0.15);
      this.v = this.v.map((v, i) => v + a[i] * dt); this.x = this.x.map((x, i) => x + this.v[i] * dt); this.F = F;
      if (this.rec && this.rec.rows.length < 600000) this.rec.rows.push([this.tl - this.rec.t0, ...this.x, ...this.v, ...F, ...this.e, this.ramp]);
    }
    return this.state();
  }
  state() {
    const P0 = this.path, S = this.now;
    return { t: this.tl, x: this.x, v: this.v, f: this.F, e: this.e, cal: true, connected: true, sim: true, on: this.on, ramp: this.ramp,
      hz: 1000, err: 0, rec: !!this.rec, rec_s: this.rec ? this.tl - this.rec.t0 : 0, rec_label: this.rec ? this.rec.label : "",
      last_file: this.lastFile, dev: "browser simulator", msg: this.msg, msg_id: this.msg_id, path_s: this.s, path_d: this.d,
      par: { kind: this.kind, xd: this.tgt.xd, rpy: this.tgt.rpy, k: this.tgt.k, b: this.tgt.b, fmax: this.fmax,
        xd_now: S.xd, k_now: S.k, rpy_now: S.rpy, fmax_now: this.fmaxNow,
        path: { shape: P0.shape, a: P0.a, b: P0.b, c: P0.c, length: P0.length }, band: [this.tgt.w, this.tgt.cap], band_now: [S.w, S.cap] },
      control: { holder: "you", you: true, watching: 1, names: [] } };
  }
}

// =========================================================================================== connection
const params = new URLSearchParams(location.search);
const VIEW_TV = params.get("view") === "tv";
FR = (VIEW_TV && frameFromUrl()) || sanitizeFrame(store.get("track.frame", null));
const URL_KEY = params.get("key") || "";
if (URL_KEY && !VIEW_TV) {          // a ?key= link is used for this page and removed from the address bar
  params.delete("key"); history.replaceState(null, "", location.pathname + (params.toString() ? "?" + params : "") + location.hash);
}
const KEY = () => URL_KEY || store.get("key", "") || store.get("viewkey", "");
const CLIENT = (() => {
  try { const b = new Uint8Array(8); crypto.getRandomValues(b); return Array.from(b, x => x.toString(16).padStart(2, "0")).join(""); }
  catch { return Math.random().toString(36).slice(2, 12) + Date.now().toString(36); }
})();

const app = { mode: "connecting", hello: null, S: null, sim: null, lastMsgId: -1, es: null, lastStateAt: 0, streamStart: 0, lastPingOk: 0 };
const live = () => app.mode === "live";
const viewOnly = () => live() && !!app.hello && app.hello.role === "view";
const inControl = () => !live() || !!(app.S && app.S.control && app.S.control.you);
const myName = () => (VIEW_TV ? "" : ($("#my-name").value || "").trim());
const engineHasPath = () => !live() || !app.S || !app.S.par || "path" in app.S.par;
const simulated = () => !live() || !!(app.S && app.S.sim);

async function api(path, body) {
  const opt = { headers: { "X-Lab-Key": KEY() } };
  if (body !== undefined) { opt.method = "POST"; opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify({ client: CLIENT, name: myName(), ...body }); }
  const r = await fetch("api/" + path + (path.includes("?") ? "&" : "?") + "client=" + CLIENT, opt);
  let j = null; try { j = await r.json(); } catch {}
  if (!r.ok) throw Object.assign(new Error((j && j.error) || r.statusText), { status: r.status, body: j });
  return j;
}
async function connect() {
  try {
    const r = await fetch("api/hello?client=" + CLIENT, { headers: { "X-Lab-Key": KEY() } });
    if (r.status === 403) { app.mode = "needkey"; return; }
    if (!r.ok) throw new Error("no server");
    app.hello = await r.json(); app.mode = "live";
    if (URL_KEY && !VIEW_TV) store.set(app.hello.role === "control" ? "key" : "viewkey", URL_KEY);
  } catch { app.mode = "sim"; }
}
function startStream() {
  app.streamStart = performance.now();
  if (live()) {
    const open = () => {
      app.es = new EventSource("api/stream?key=" + encodeURIComponent(KEY()) + "&client=" + CLIENT);
      app.es.onmessage = ev => { let s; try { s = JSON.parse(ev.data); } catch { return; } app.lastStateAt = performance.now(); onState(s); };
      app.es.onerror = () => { app.es.close(); setTimeout(open, 1500); };
    };
    open();
    setInterval(() => api("ping", {}).then(c => { app.lastPingOk = performance.now(); if (app.S) app.S.control = c; noteControl(); renderChips(); }).catch(() => {}), 400);
    setInterval(watchConnection, 300);
    if (!VIEW_TV) setInterval(pilotLive, 100);
  } else if (app.mode === "sim") {
    app.sim = new LocalSim();
    app.sim.handle("set fmax " + P.fmax);
    scenarioCommands(P.level).forEach(c => app.sim.handle(c));
    app.sim.pilot = t => (P.pilot ? pilotTarget(t) : null);
    // Every animation frame; and when the browser holds animation frames back (a background tab), from a timer,
    // so the simulated time keeps up with the clock (step() catches up at most 1 s at a time).
    let lastTick = 0;
    const tick = () => { lastTick = performance.now(); onState(app.sim.step()); };
    const loop = () => { tick(); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
    setInterval(() => { if (performance.now() - lastTick > 200) tick(); }, 100);
  }
}
function staleInfo() {
  if (!live()) return null;
  const quiet = (performance.now() - Math.max(app.lastStateAt, app.streamStart)) / 1000;
  if (quiet > 1.5) return { why: "server", secs: quiet };
  const age = app.S && app.S.age;
  if (typeof age === "number" && age > 1) return { why: "engine", secs: age };
  return null;
}

// The lab server's whitelist (CMD_PATTERNS in lab/haply_lab_v2.py), checked here as well: the server refuses the
// whole batch if one command does not match.
const FLOAT = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const CMD_OK = [/^forces [01]$/, /^set kind (free|impedance|wall|custom|path)$/, new RegExp(`^set (xd|rpy|k|b) ${FLOAT} ${FLOAT} ${FLOAT}$`),
  new RegExp(`^set fmax ${FLOAT}$`), new RegExp(`^set path (line|sine|circle) ${FLOAT} ${FLOAT} ${FLOAT}$`),
  new RegExp(`^set band ${FLOAT} ${FLOAT}$`), /^rec (start [A-Za-z0-9 _-]{0,60}|stop)$/, new RegExp(`^sim ${FLOAT} ${FLOAT} ${FLOAT}$`)];
function send(cmds, quiet = false) {
  if (!Array.isArray(cmds)) cmds = [cmds];
  const failed = m => { app.lastSendError = m; if (!quiet) toast(m, "bad"); return false; };
  const bad = cmds.find(c => typeof c !== "string" || !CMD_OK.some(re => re.test(c)));
  if (bad !== undefined) return Promise.resolve(failed("not sent, this command is not allowed: " + bad));
  if (!live()) { if (!app.sim) return Promise.resolve(false); cmds.forEach(c => app.sim.handle(c)); return Promise.resolve(true); }
  return api("cmd", { cmds }).then(() => true, e => failed(e.message));
}
async function stopForces() {
  toastHoldUntil = 0;
  app._forceConfirmed = false;                          // a deliberate stop: the safety checklist before forces go on again
  clearTimeout(app._autoTimer);
  if (!live()) { app.sim.handle("forces 0"); return; }
  try { await api("stop", {}); toast("Stop sent: the forces switch off.", "good"); }
  catch (e) { toast(`The stop did not reach the lab (${e.message}). If the handle still pushes, switch off the motor power.`, "bad"); }
}

// =========================================================================================== state
const trail = [];                 // handle positions: the whole trial while one is recorded, else the last second or two
const errHist = [];               // [t, distance from the path (mm)] for the strip chart
let trailRec = "";
const BAD_MSG = /off:|cannot|lost|unknown|error|not allowed|refused|rejected|NOT saved/i;
function onState(s) {
  const prev = app.S;
  app.S = s;
  if (s.msg_id !== undefined && s.msg_id !== app.lastMsgId) {
    if (app.lastMsgId >= 0 && s.msg && !VIEW_TV) {
      const bad = BAD_MSG.test(s.msg);
      if (bad || performance.now() > toastHoldUntil) toast(s.msg, bad ? "bad" : "info");
      if (/^forces off:/.test(s.msg)) app._forceConfirmed = false;      // after a safety cut-off, the checklist again
    }
    app.lastMsgId = s.msg_id;
  }
  if (prev && (prev.connected !== s.connected || prev.released !== s.released || (prev.cal && !s.cal))) app._forceConfirmed = false;
  // forces went off: after the end of a trial (this page switched them off) the next trial needs no checklist;
  // any other way (Stop on another page, a safety cut-off, the watchdog) it does
  if (prev && prev.on && !s.on) { if (app._routineOff) app._routineOff = false; else app._forceConfirmed = false; }
  // trail and error history
  const recLabel = s.rec && /^track_/.test(s.rec_label || "") ? s.rec_label : "";
  if (recLabel !== trailRec) { trail.length = 0; trailRec = recLabel; }
  if (s.cal && vec3(s.x)) { trail.push(s.x.slice()); if (trail.length > (trailRec ? 20000 : 90)) trail.shift(); }
  const G = geom(s);
  if (errHist.length && s.t < errHist[errHist.length - 1][0]) errHist.length = 0;       // the engine restarted
  if (G && s.cal && num(s.path_d) !== null) errHist.push([s.t, s.path_d * 1000]);
  while (errHist.length && errHist[0][0] < s.t - 10) errHist.shift();
  noteControl();
  if (!VIEW_TV) { trialTick(s, G); dirTick(s); }
  frame(s, G);
}
function noteControl() {
  if (!live() || VIEW_TV) return;
  const you = !!(app.S && app.S.control && app.S.control.you);
  if (app._wasYou && !you) {
    if (performance.now() - (app._tookAt || 0) < 1500) return;
    app._forceConfirmed = false;
    clearTimeout(app._autoTimer);
    if (T.phase !== "idle" && T.phase !== "saving") { T.phase = "idle"; T.msg = { text: "The trial stopped: this page lost control of the device.", cls: "bad" }; }
    if (!app._releasing) toast("You are no longer in control of the device (control was released, or this page was quiet for 3 s).", "bad", 4000);
  }
  if (app._wasYou !== you) { app._releasing = false; app._wasYou = you; renderControls(); renderTrial(); }
}

// The path the engine really runs now (from its state), in world coordinates. null if it runs something else.
let pathCache = { key: "", path: null };
function geom(s) {
  const par = s && s.par;
  if (!par || par.kind !== "path" || !par.path || !SHAPES[par.path.shape]) return null;
  const pp = par.path, key = [pp.shape, pp.a, pp.b, pp.c].join(" ");
  if (pathCache.key !== key) pathCache = { key, path: buildPath(pp.shape, +pp.a, +pp.b, +pp.c) };
  const path = pathCache.path;
  const rpy = vec3(par.rpy_now) || vec3(s.rpy_now) || vec3(par.rpy) || [0, 0, 0], xd = vec3(par.xd_now) || vec3(par.xd) || [0, 0, 0];
  const R = R_from_rpy(rpy), band = Array.isArray(par.band_now) ? par.band_now : Array.isArray(par.band) ? par.band : [0.003, 0.02];
  const W = path.pts.map(p => add(xd, mul(R, p)));
  let ext = 0; W.forEach(p => (ext = Math.max(ext, dist(p, xd))));
  return { path, W, R, rpy, xd, w: +band[0] || 0, cap: +band[1] || 0.02, closed: path.closed, length: path.length,
    start: W[0], end: W[W.length - 1], ext };
}

// =========================================================================================== chips and banners
let lastChips = 0;
function renderChips() {
  if (VIEW_TV) return;
  const s = app.S || {}, c = s.control || {}, st = staleInfo(), chips = [];
  const chip = (cls, text) => chips.push(h("span", { class: "chip " + cls }, h("i"), text));
  if (st) chip("bad", st.why === "server" ? "connection lost" : "no data from the engine");
  if (app.mode === "needkey") chip("bad", "needs the lab key");
  else if (!live()) chip("warn", "simulator (no device)");
  else if (s.sim) chip("warn", "lab engine: simulator");
  else if (s.released) chip("warn", "device released to a program");
  else chip(s.connected ? "good" : "bad", s.connected ? "Inverse3 #" + s.dev : "no device");
  if (live() && s.connected && !s.sim && !s.released) chip(s.cal ? "good" : "bad", s.cal ? "calibrated" : "NOT calibrated");
  if (st) chip("bad", "forces: unknown");
  else chip(s.on ? "good" : "", s.on ? `forces ON${s.ramp < 1 ? " " + Math.round(s.ramp * 100) + "%" : ""}` : "forces off");
  if (s.hz && !st) chip("", Math.round(s.hz) + " Hz");
  if (live()) chip(c.you ? "good" : c.holder ? "warn" : "", c.you ? "you are in control" : c.holder ? "in control: " + c.holder : "nobody in control");
  if (viewOnly()) chip("", "watch-only link");
  if (s.rec) chip("rec", "REC " + fmt(s.rec_s, 1) + " s");
  if (live() && !st && app.lastPingOk && performance.now() - app.lastPingOk > 2500) chip("bad", "server not answering");
  $("#chips").replaceChildren(...chips);
  const btn = $("#control-btn");
  btn.classList.toggle("hidden", !live() || viewOnly());
  btn.textContent = c.you ? "Release control" : "Take control";
  btn.classList.toggle("primary", !c.you);
  $("#btn-stop").classList.toggle("hidden", !(s.on || st));
}
function renderConnBanner() {
  const st = staleInfo(), b = $("#conn-banner");
  b.classList.toggle("hidden", !st);
  if (!st) return;
  const t = st.secs > 90 ? "more than a minute" : Math.round(st.secs) + " s";
  b.textContent = (st.why === "server" ? `Connection lost: no news from the lab server for ${t}.` : `Connection lost: the lab engine has sent nothing for ${t}.`) +
    (VIEW_TV ? "" : " Everything on this page is out of date, and forces cannot be switched on. If the handle pushes, press Stop forces, or switch off the motor power.");
}
function watchConnection() {
  const st = staleInfo();
  if (st || !!st !== app._wasStale) { renderChips(); if (app.S && !VIEW_TV) renderForceButton(app.S); }
  app._wasStale = !!st;
  renderConnBanner();
}
function renderModeBanner() {
  if (VIEW_TV) return;
  const b = $("#mode-banner"), out = [];
  if (app.mode === "needkey") out.push(status("bad", "This page needs the lab key. Open it from the lab console (it remembers the key), or from the link your instructor gave you."));
  else if (!live()) out.push(status("info", "Simulator: there is no lab server here, so the device and its forces are simulated in this browser. Drag in the top or side view to move the virtual hand, or let the virtual participant (card 3) do the trials."));
  else if (!engineHasPath()) out.push(status("bad", "The lab engine running now is older than this page: it has no path scenario. Ask the instructor to update the lab console (engine v2)."));
  else if (viewOnly()) out.push(status("info", "Watch-only link: you can watch, and stop the forces, but not drive the device."));
  b.replaceChildren(...out);
}

// =========================================================================================== control and forces
function forcesBlocked(s) {
  if (DW.on) return "Finish setting the directions first (or cancel it).";
  if (viewOnly()) return "This is a watch-only link: you can watch and stop the forces, but not switch them on.";
  if (!inControl()) return "Take control first (button at the top right).";
  if (live() && document.hidden) return "This page is in the background: forces only go on while you can see it.";
  if (staleInfo()) return "There is no live data from the lab right now, so forces cannot be switched on.";
  if (!engineHasPath()) return "The lab engine has no path scenario (it is older than this page).";
  if (live() && !s.sim) {
    if (s.released) return "The device is released to a terminal program. Give it back to the console first (Terminal tab).";
    if (!s.connected) return "No device is connected: check the blue USB cable on the Pi, then wait a few seconds.";
    if (!s.cal) return "Calibrate the device first: rest the cursor on the magnetic dock until the LED changes colour.";
  }
  return "";
}
// Does the engine run this page's path, with this guidance level? (targets, as the engine reports them)
function engineMatchesP(level) {
  const s = app.S, par = s && s.par;
  if (!par || par.kind !== "path" || !par.path) return false;
  const [a, b, c] = pathArgs(), g = gainAt(level), near = (x, y, tol) => Math.abs(+x - y) <= tol;
  const rpy = planeRpy(P.plane).map(v => +f5(v));
  return par.path.shape === P.shape && near(par.path.a, a, 2e-5) && near(par.path.b, b, 2e-5) && near(par.path.c, c, 1e-4) &&
    Array.isArray(par.band) && near(par.band[0], P.w / 1000, 2e-5) && near(par.band[1], capMm() / 1000, 2e-5) &&
    !!vec3(par.k) && near(par.k[0], g.k, 0.06) && !!vec3(par.b) && near(par.b[0], g.b, 0.006) &&
    !!vec3(par.xd) && par.xd.every((v, i) => near(v, P.xd[i], 2e-5)) &&
    !!vec3(par.rpy) && par.rpy.every((v, i) => Math.abs(wrapPi(v - rpy[i])) < 1e-3) && near(par.fmax, P.fmax, 0.006);
}
async function engineMatches(level, ms) {
  const t0 = performance.now();
  while (!engineMatchesP(level)) {
    if (performance.now() - t0 > ms) return false;
    await new Promise(r => setTimeout(r, 50));
  }
  return true;
}
// Switch forces on with this page's path at the given guidance level. The checklist first (once per turn at the
// device), then the scenario, and "forces 1" only once the engine shows it has the scenario.
async function switchForcesOn(level) {
  const s = app.S || {};
  toastHoldUntil = 0;
  if (app._switchingOn) return false;
  const why = forcesBlocked(s);
  if (why) { toast(why, "bad"); return false; }
  if (live() && !s.sim && !app._forceConfirmed) {
    const boxes = ["The motor power cable is plugged in (feedback works without it; forces need it).",
      "The participant is holding the handle firmly.", "Nobody's face or fingers are near the arms.",
      "I know: the red “Stop forces” button at the top of the page (or closing the page) switches forces off within 2 s."].map(t => h("label", {}, h("input", { type: "checkbox" }), h("span", { text: t })));
    const body = h("div", {}, ...boxes);
    const ok = await modal("Before forces go on", body, [{ label: "Cancel", value: false },
      { label: "Switch forces on", cls: "primary", value: true, check: () => { const all = $$("input", body).every(c => c.checked); if (!all) toast("Tick all four boxes first.", "bad"); return all; } }]);
    if (!ok) return false;
  }
  app._switchingOn = true;
  try {
    const again = () => forcesBlocked(app.S || {});
    if (again()) { toast(again(), "bad"); return false; }
    clearTimeout(sendTimer);
    if (!(await send(scenarioCommands(level)))) { toast(`These settings were not accepted (${app.lastSendError}), so forces stay off.`, "bad"); return false; }
    if (!(await engineMatches(level, 1500))) {
      const m = (app.S && app.S.msg) || "";
      toast(`The device has not taken these settings${m ? ` (its last message: “${m}”)` : ""}, so forces stay off.`, "bad"); return false;
    }
    if (again()) { toast(again(), "bad"); return false; }
    if (await send("forces 1")) {
      if (live() && document.hidden) { send("forces 0", true); app._hiddenOff = true; return false; }   // went to the background meanwhile
      app._forceConfirmed = live() && !s.sim; return true;
    }
    return false;
  } finally { app._switchingOn = false; }
}
function renderForceButton(s) {
  const btn = $("#btn-forces"), st = staleInfo(), why = s.on ? "" : forcesBlocked(s), par = s.par || {};
  btn.textContent = s.on ? "Forces are ON — switch off" : st ? "No live data — forces cannot go on" : "Forces are OFF — switch on";
  btn.className = "btn big forcebtn " + (s.on ? "danger" : "good");
  btn.disabled = !s.on && (!!why || T.phase !== "idle");
  const lim = num(par.fmax) ?? P.fmax, now = num(par.fmax_now);
  const rising = now !== null && now < lim - 0.05 ? ` (rising to it at 2 N/s, now ${fmt(now, 1)} N)` : "";
  $("#force-note").textContent = s.on ? (inControl() ? `Force limit ${fmt(lim, 1)} N${rising}. Closing this page also switches forces off within 2 s.`
      : `Force limit ${fmt(lim, 1)} N${rising}. You are watching: you can still switch the forces off, here or with Stop forces at the top.`) :
    why ? (inControl() || viewOnly() ? why : "Take control (top right) to change anything. You can still watch, and stop the forces.") :
    "Forces fade in over 1 s. A trial with guidance above 0 % switches them on for you (after the safety checklist).";
}

// =========================================================================================== settings UI
const SLIDERS = [
  { id: "k", label: "Wall stiffness k", min: 0, max: 1000, step: 10, unit: "N/m (at 100 %)" },
  { id: "b", label: "Damping b", min: 0, max: 10, step: 0.1, unit: "N·s/m (at 100 %)" },
  { id: "w", label: "Free band (wall depth)", min: 0, max: 15, step: 0.5, unit: "mm from the path" },
  { id: "cap", label: "Capture distance", min: 5, max: 40, step: 1, unit: "mm: the wall stops growing here, then fades out over 1 cm" },
  { id: "fmax", label: "Force limit", min: 0.5, max: 4, step: 0.1, unit: "N" },
];
let sendTimer;
function pushParams() {
  store.set("track.P", P);
  renderControls();
  if (!inControl() || T.phase !== "idle" || app.mode === "needkey") return;
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => send(scenarioCommands(P.level)), 80);
}
function setP(name, value) {
  const next = sanitize({ ...P, [name]: value });
  if (next.cap < next.w + 5) {                         // the capture distance stays at least 5 mm beyond the free band
    if (name === "cap") next.w = Math.max(0, next.cap - 5); else next.cap = Math.min(RANGE.cap[1], next.w + 5);
  }
  P = next; pushParams();
}
function buildControls() {
  $("#sliders").replaceChildren(...SLIDERS.map(s => h("div", {},
    h("div", { class: "sl" }, h("span", { text: s.label }),
      h("input", { type: "range", id: "sl-" + s.id, min: s.min, max: s.max, step: s.step, "aria-label": s.label, oninput: e => setP(s.id, +e.target.value) }),
      h("input", { type: "number", id: "nv-" + s.id, min: s.min, max: s.max, step: s.step, "aria-label": s.label + " (" + s.unit + ")", onchange: e => setP(s.id, +e.target.value) })),
    h("div", { class: "sl", style: "margin-top:-6px" }, h("span"), h("span", { class: "u", text: s.unit }), h("span")))));
  $("#sl-level").addEventListener("input", e => setP("level", +e.target.value));
  $("#nv-level").addEventListener("change", e => setP("level", +e.target.value));
  $$("[data-p]").forEach(inp => inp.addEventListener(inp.type === "checkbox" ? "change" : "change", e => {
    const k = inp.dataset.p, v = inp.type === "checkbox" ? inp.checked : inp.type === "number" ? +inp.value : inp.value;
    if (k === "pilot" && app.sim) app.sim.handTgt = app.sim.hand.slice();
    setP(k, v);
  }));
  const seg = (id, key) => $$(`#${id} button`).forEach(b => b.addEventListener("click", () => setP(key, b.dataset.v)));
  seg("seg-shape", "shape"); seg("seg-plane", "plane"); seg("seg-order", "order");
  ["x", "y", "z"].forEach((a, i) => $("#xd-" + a).addEventListener("change", e => {
    const v = +e.target.value; if (!Number.isFinite(v)) return;
    const xd = P.xd.slice(); xd[i] = clamp(v / 1000, -0.3, 0.3); setP("xd", xd);
  }));
  $("#btn-centre").addEventListener("click", () => {
    const s = app.S || {};
    if (!s.cal || !vec3(s.x)) { toast("There is no handle position yet (is the device calibrated?).", "bad"); return; }
    setP("xd", s.x.map(v => clamp(r3(v), -0.3, 0.3)));
    toast("The path is now centred on the handle.");
  });
  $("#btn-forces").addEventListener("click", () => { const s = app.S || {}; if (s.on) stopForces(); else switchForcesOn(P.level); });
  $("#btn-zoom-in").addEventListener("click", () => (cam.zoom = Math.min(4, cam.zoom * 1.25)));
  $("#btn-zoom-out").addEventListener("click", () => (cam.zoom = Math.max(0.4, cam.zoom / 1.25)));
  $("#btn-new-session").addEventListener("click", newSession);
  $("#btn-trial-start").addEventListener("click", () => startTrial());
  $("#btn-trial-abort").addEventListener("click", abortTrial);
  $("#btn-trial-skip").addEventListener("click", () => moveSession(+1));
  $("#btn-trial-back").addEventListener("click", () => moveSession(-1));
  $("#res-who").addEventListener("change", renderResults);
  $("#res-all").addEventListener("change", renderResults);
  $("#btn-res-csv").addEventListener("click", downloadResults);
  $("#btn-res-refresh").addEventListener("click", loadResults);
  $("#btn-dir-set").addEventListener("click", startDirections);
  $("#btn-dir-reset").addEventListener("click", resetDirections);
  // TV (its link is set in updateFrameUI: it carries the participant's frame)
  $("#btn-tv-show").addEventListener("click", async () => {
    if (!live() || !app.hello || !app.hello.tv) { toast("The lab TV can only be used from the lab computer's own page (the Pi).", "bad"); return; }
    const ok = await modal("Show this experiment on the lab TV?", h("p", { text: "The TV switches to the Pi's input (HDMI 1) and shows the path, the handle, the force and the error, and the results so far. Only do this if nobody else is using the TV right now." }),
      [{ label: "Cancel", value: false }, { label: "Show it on the TV", cls: "primary", value: true }]);
    if (!ok) return;
    try {
      try { await api("tv", { action: "show", view: "track_v2", frame: FR ? FR.R.flat().map(v => +v.toFixed(5)) : null }); toast("Showing on the lab TV (takes a few seconds)."); }
      catch (e) {
        if (e.status !== 400) throw e;       // a lab server that knows only the first TV view: show that one
        await api("tv", { action: "show", view: "track" });
        toast("Showing on the lab TV, but in the device's own directions: this lab server knows only the first version of the TV view.", "bad", 6000);
      }
    } catch (e) { toast("TV: " + e.message, "bad"); }
  });
  $("#btn-tv-off").addEventListener("click", async () => {
    if (!live() || !app.hello || !app.hello.tv) { toast("The lab TV can only be used from the lab computer's own page (the Pi).", "bad"); return; }
    try { await api("tv", { action: "off" }); toast("The TV shows the clock again."); } catch (e) { toast("TV: " + e.message, "bad"); }
  });
  setupViewInput();
}
function renderControls() {
  if (VIEW_TV) return;
  const ctl = inControl() && app.mode !== "needkey", busy = T.phase !== "idle";
  const val = (el, v) => { if (document.activeElement !== el) el.value = v; };
  SLIDERS.forEach(s => { val($("#sl-" + s.id), P[s.id]); val($("#nv-" + s.id), P[s.id]); });
  val($("#sl-level"), P.level); val($("#nv-level"), P.level);
  $$("[data-p]").forEach(inp => { if (inp.type === "checkbox") inp.checked = !!P[inp.dataset.p]; else val(inp, P[inp.dataset.p]); });
  ["x", "y", "z"].forEach((a, i) => val($("#xd-" + a), Math.round(P.xd[i] * 1000)));
  const press = (id, v) => $$(`#${id} button`).forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === v)));
  press("seg-shape", P.shape); press("seg-plane", P.plane); press("seg-order", P.order);
  $$("[data-shapes]").forEach(l => l.classList.toggle("hidden", !l.dataset.shapes.split(" ").includes(P.shape)));
  // the device settings: only for the driver, and never during a trial (the conditions must not change mid-trial)
  $$("#sliders input, #sl-level, #nv-level, #seg-shape button, #seg-plane button, [data-shapes] input, #xd-x, #xd-y, #xd-z, #btn-centre")
    .forEach(e => (e.disabled = !ctl || busy));
  $("#btn-dir-set").disabled = busy || DW.on || app.mode === "needkey";
  $("#btn-dir-reset").disabled = busy || DW.on || !FR;
  const g = gainAt(P.level), path = buildPath(P.shape, ...pathArgs());
  $("#eff").textContent = `At ${P.level} %: k = ${g.k} N/m, b = ${fmt(g.b, 2)} N·s/m. ` +
    (P.level === 0 ? "No haptic guidance: the handle moves freely." : `At the edge of the capture distance the wall pushes with up to ${fmt(Math.min(P.fmax, g.k * (capMm() - P.w) / 1000), 1)} N.`);
  const s = app.S || {}, far = s.cal && vec3(s.x) ? dist(s.x, P.xd) : null;
  $("#profile-note").textContent = `${profileText(P.shape, ...pathArgs())}, ${PLANES[P.plane].label}; ${Math.round(path.length * 1000)} mm to follow` +
    (P.shape === "circle" ? " (one lap, anticlockwise from the start point)." : " (from the start point to the end).") +
    (far !== null && far > 0.08 ? ` The centre is ${Math.round(far * 1000)} mm from the handle: “Centre on the handle” puts it within reach.` : "");
  $("#row-pilot").classList.toggle("hidden", !simulated());
  const S = session();
  $("#session-info").textContent = S ? `Session of ${S.pid}: ${S.plan.length} trials, ${Math.min(S.idx, S.plan.length)} done.` : "No session yet.";
  renderTrial();
}

// =========================================================================================== session and trials
// A session: one participant, a plan of guidance levels (one per trial), and the index of the next trial.
function session() {
  const S = store.get("track.session", null);
  return S && Array.isArray(S.plan) && S.plan.every(Number.isFinite) && Number.isInteger(S.idx) ? S : null;
}
const saveSession = S => store.set("track.session", S);
async function newSession() {
  if (T.phase !== "idle") { toast("Finish or abort the trial first.", "bad"); return; }
  const pid = cleanPid(P.pid);
  if (!pid) { toast("Type a participant ID first (letters, digits and -).", "bad"); return; }
  const levels = parseLevels(P.levels);
  if (!levels) { toast("Guidance levels: numbers from 0 to 100, separated by commas (for example 0, 25, 50, 75, 100).", "bad"); return; }
  let plan = [];
  levels.forEach(l => { for (let i = 0; i < P.per; i++) plan.push(l); });
  if (P.order === "random") for (let i = plan.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [plan[i], plan[j]] = [plan[j], plan[i]]; }
  if (P.washout) for (let i = 0; i < P.per; i++) plan.push(0);
  if (plan.length > 99) { toast("At most 99 trials in one session.", "bad"); return; }
  const old = session();
  if (old && old.idx > 0 && old.idx < old.plan.length) {
    const ok = await modal("Start a new session?", h("p", { text: `The session of ${old.pid} has ${old.plan.length - old.idx} trials left. Its finished trials stay saved.` }),
      [{ label: "Cancel", value: false }, { label: "New session", cls: "primary", value: true }]);
    if (!ok) return;
  }
  const d = new Date();
  saveSession({ pid, id: `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`, plan, idx: 0 });
  T.msg = null;
  $("#res-who").value = pid;
  renderControls(); renderResults();
  toast(`New session for ${pid}: ${plan.length} trials.`);
}
function moveSession(step) {
  const S = session();
  if (!S || T.phase !== "idle") return;
  S.idx = clamp(S.idx + step, 0, S.plan.length); saveSession(S); T.msg = null; renderControls();
}

const START_TOL = 0.008, STAY_TOL = 0.015, END_TOL = 0.010, COUNTDOWN_S = 3;
const T = { phase: "idle", trial: null, msg: null };   // phases: idle, tostart, countdown, starting, tracing, saving
const STATUS_TEXT = { done: "finished", timeout: "time limit", aborted: "aborted", stopped: "recording stopped", "forces-off": "forces went off" };
function trialBlocked(s) {
  if (app.mode === "needkey") return "This page needs the lab key.";
  if (viewOnly()) return "This is a watch-only link.";
  if (DW.on) return "Finish setting the directions first (or cancel it).";
  if (!inControl()) return "Take control first (button at the top right).";
  if (live() && document.hidden) return "This page is in the background.";
  if (staleInfo()) return "There is no live data from the lab right now.";
  if (!engineHasPath()) return "The lab engine has no path scenario (it is older than this page).";
  if (live() && !s.sim && (!s.connected || !s.cal || s.released)) return forcesBlocked(s) || "The device is not ready.";
  if (s.rec) return /^track_/.test(s.rec_label || "") ? "A trial recording from before is still running: take control again (it is stopped then), or stop it in the console's Experiment tab."
    : "A recording is running already: stop it first (console, Experiment tab).";
  return "";
}
async function startTrial() {
  if (T.phase !== "idle" || app._startingTrial) return;
  const S = session();
  if (!S) { toast("Start a session first (card 3).", "bad"); return; }
  if (S.idx >= S.plan.length) { toast("This session is complete. Start a new session for more trials.", "bad"); return; }
  const why = trialBlocked(app.S || {});
  if (why) { toast(why, "bad"); return; }
  app._startingTrial = true;
  try {
    const level = S.plan[S.idx], g = gainAt(level);
    clearTimeout(sendTimer);
    if (!(await send(scenarioCommands(level)))) return;
    if (!(await engineMatches(level, 2000))) { toast("The device has not taken this trial's settings, so the trial did not start.", "bad"); return; }
    if (!FR && !app._dirWarned) { app._dirWarned = true; toast("The participant's directions are not set (card 0): the views use the device's own axes.", "bad", 4000); }
    if (level > 0 && !(app.S || {}).on && !(await switchForcesOn(level))) { toast("The trial needs forces on (guidance " + level + " %).", "bad"); return; }
    P.level = level; store.set("track.P", P);       // "Guidance now" shows what the device runs, during and after the trial
    const s = app.S || {};
    const [a, b, c] = pathArgs();
    T.trial = { n: S.idx + 1, of: S.plan.length, level, k: g.k, b: g.b, pid: S.pid, session: S.id,
      label: `track_${S.pid}_t${pad2(S.idx + 1)}_g${level}_${P.shape}`, startFile: s.last_file || "",
      shape: P.shape, a, bb: b, c, plane: P.plane, xd: P.xd.slice(), w: P.w, cap: capMm(), fmax: P.fmax, limit: P.limit, frame: FR,
      sMax: 0, unwrap: 0, sPrev: null, progress: 0, phi: [0, 1, 2, 3, 4, 5].map(() => Math.random() * 2 * Math.PI) };
    T.phase = "tostart"; T.msg = null;
    renderControls();
  } finally { app._startingTrial = false; }
}
function abortTrial() {
  if (T.phase === "tostart" || T.phase === "countdown") { T.phase = "idle"; T.msg = { text: "Trial cancelled before it started: nothing was recorded.", cls: "" }; renderControls(); }
  else if (T.phase === "starting" || T.phase === "tracing") endTrial("aborted");
}
function trialTick(s, G) {
  if (T.phase === "idle" || T.phase === "saving") return;
  const tr = T.trial, now = performance.now();
  if (!G || !s.cal || !vec3(s.x)) {
    if (T.phase === "countdown") T.phase = "tostart";
    if (T.phase === "tracing") endTrial("stopped");
    return;
  }
  if (T.phase === "tostart") {
    if (dist(s.x, G.start) < START_TOL) { T.phase = "countdown"; T.cdAt = now; }
  } else if (T.phase === "countdown") {
    if (dist(s.x, G.start) > STAY_TOL) T.phase = "tostart";
    else if (now - T.cdAt >= COUNTDOWN_S * 1000) {
      T.phase = "starting"; T.recAt = now;
      send(`rec start ${tr.label}`).then(ok => { if (!ok && T.phase === "starting") { T.phase = "idle"; T.msg = { text: "The recording did not start: " + app.lastSendError, cls: "bad" }; renderControls(); } });
    }
  } else if (T.phase === "starting") {
    if (s.rec && s.rec_label === tr.label) { T.phase = "tracing"; T.goT = s.t; T.goAt = now; tr.sPrev = s.path_s; tr.forcesWereOn = !!s.on; }
    else if (now - T.recAt > 4000) { T.phase = "idle"; T.msg = { text: "The recording did not start" + (s.msg ? ` (the device says: “${s.msg}”)` : "") + ".", cls: "bad" }; renderControls(); }
  } else if (T.phase === "tracing") {
    if (!s.rec) { endTrial("stopped"); return; }
    if (tr.level > 0 && !s.on) { endTrial("forces-off"); return; }
    // progress along the path, counted only near it (far away the nearest point can jump)
    if (num(s.path_s) !== null && num(s.path_d) !== null && s.path_d < 0.03) {
      if (G.closed) {
        if (tr.sPrev !== null) { let ds = s.path_s - tr.sPrev; if (ds > G.length / 2) ds -= G.length; else if (ds < -G.length / 2) ds += G.length; tr.unwrap += ds; }
      } else tr.sMax = Math.max(tr.sMax, s.path_s);
      tr.sPrev = s.path_s;
    }
    tr.progress = clamp((G.closed ? Math.abs(tr.unwrap) : tr.sMax) / G.length, 0, 1);
    tr.elapsed = s.t - T.goT;
    const endPt = G.closed ? G.start : G.end;
    if (tr.progress >= (G.closed ? 0.97 : 0.9) && dist(s.x, endPt) < END_TOL) endTrial("done");
    else if (tr.elapsed > tr.limit) endTrial("timeout");
  }
}
async function endTrial(why) {
  if (T.phase !== "tracing" && T.phase !== "starting") return;
  const tr = T.trial;
  tr.status = why; T.phase = "saving";
  renderControls();
  // stop the recording, and the forces: between trials the device pushes nothing (the next trial switches them on
  // again, with its own guidance level, fading in over 1 s; no checklist again for the same person at the device)
  const endCmds = [];
  if (app.S && app.S.rec) endCmds.push("rec stop");
  if (app.S && app.S.on) { app._routineOff = true; endCmds.push("forces 0"); }
  if (endCmds.length && !(await send(endCmds, true)) && app.S && app.S.on) stopForces();
  // the engine writes the file in the background: wait for its name
  const t0 = performance.now();
  let file = "";
  while (performance.now() - t0 < 25000) {
    const lf = (app.S && app.S.last_file) || "";
    if (lf && lf !== tr.startFile && lf.includes("__" + tr.label)) { file = lf; break; }
    await new Promise(r => setTimeout(r, 100));
  }
  if (!file) {
    T.phase = "idle"; T.msg = { text: "The recording was not saved (or this page could not see it). The trial does not count: run it again.", cls: "bad" };
    renderControls(); return;
  }
  let m;
  try { m = trialMetrics(await fetchRecording(file), tr.w / 1000); }
  catch (e) { T.phase = "idle"; T.msg = { text: `Saved as ${file}, but it could not be read back (${e.message}).`, cls: "bad" }; renderControls(); return; }
  const rec = { type: "track-trial", v: 1, participant: tr.pid, session: tr.session, trial: tr.n, of: tr.of, level: tr.level, k: tr.k, b: tr.b,
    w_mm: tr.w, cap_mm: tr.cap, fmax: tr.fmax, shape: tr.shape, size_mm: r1(tr.a * 1000), amp_mm: r1(tr.bb * 1000), cycles: tr.c,
    plane: tr.plane, centre_mm: tr.xd.map(v => r1(v * 1000)), directions: tr.frame ? "participant" : "device",
    dir_right: tr.frame ? tr.frame.R.map(r => r3(r[0])).join(" ") : "", dir_away: tr.frame ? tr.frame.R.map(r => r3(r[1])).join(" ") : "",
    dir_up: tr.frame ? tr.frame.R.map(r => r3(r[2])).join(" ") : "", path_mm: r1(pathCache.path ? pathCache.path.length * 1000 : 0),
    status: why, progress_pct: Math.round(tr.progress * 100), time_limit_s: tr.limit, ...m,
    pilot: simulated() && P.pilot, sim: simulated(), saved: new Date().toISOString(), file };
  let notesOk = true;
  if (live()) { try { await api(`recordings/${encodeURIComponent(file)}/notes`, { notes: JSON.stringify(rec) }); } catch { notesOk = false; } }
  results = results.filter(r => r.file !== file).concat([rec]);
  if (!live()) store.set("track.simresults", results.slice(-300));
  const S = session(), counts = why === "done" || why === "timeout";
  if (counts && S && S.id === tr.session && S.idx === tr.n - 1) { S.idx++; saveSession(S); }
  T.phase = "idle";
  T.msg = { text: `Trial ${tr.n} ${STATUS_TEXT[why]}: RMS error ${fmt(m.rms_mm, 1)} mm, ${fmt(m.time_s, 1)} s.` +
    (counts ? "" : " It does not count: run it again.") + (notesOk ? "" : " (The numbers could not be saved with the recording: download the results CSV.)"),
    cls: why === "done" ? "go" : "bad" };
  renderControls(); renderResults();
  const S2 = session();
  clearTimeout(app._autoTimer);
  if (P.autoNext && counts && S2 && S2.idx < S2.plan.length && !document.hidden)
    app._autoTimer = setTimeout(() => { if (T.phase === "idle" && inControl() && !document.hidden) startTrial(); }, 2000);
}
async function fetchRecording(name) {
  if (!live()) { const r = app.sim.recs.find(x => x.name === name); if (!r || !r.csv) throw new Error("no longer in memory"); return r.csv; }
  const r = await fetch(`api/recordings/${encodeURIComponent(name)}?client=${CLIENT}`, { headers: { "X-Lab-Key": KEY() } });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.text();
}
// The trial's numbers from its 1 kHz recording. |e| is the distance from the handle to the nearest point of the path.
function trialMetrics(csv, w) {
  const lines = csv.split("\n");
  let i = lines.findIndex(l => l.startsWith("Time(ms)"));
  if (i < 0) throw new Error("not a lab recording");
  let n = 0, se2 = 0, se = 0, emax = 0, out = 0, sf = 0, fpk = 0, t0 = null, t1 = 0, travel = 0, prev = null;
  for (i++; i < lines.length; i++) {
    const c = lines[i].split(",");
    if (c.length < 16) continue;
    const t = +c[1], x = [+c[3], +c[4], +c[5]], f = Math.hypot(+c[9], +c[10], +c[11]), e = Math.hypot(+c[12], +c[13], +c[14]);
    if (![t, e, f, ...x].every(Number.isFinite)) continue;
    if (t0 === null) t0 = t;
    t1 = t; n++;
    se2 += e * e; se += e; emax = Math.max(emax, e); if (e > w + 1e-6) out++;
    sf += f; fpk = Math.max(fpk, f);
    if (prev) travel += dist(x, prev);
    prev = x;
  }
  if (!n) throw new Error("the recording has no data");
  return { samples: n, time_s: r3(t1 - t0), rms_mm: r2(Math.sqrt(se2 / n) * 1000), mean_mm: r2(se / n * 1000), max_mm: r2(emax * 1000),
    outside_pct: r1(100 * out / n), meanF_N: r3(sf / n), peakF_N: r3(fpk), travel_mm: r1(travel * 1000) };
}
function renderTrial() {
  if (VIEW_TV) return;
  const S = session(), tr = T.trial, ph = T.phase, s = app.S || {};
  const head = $("#trial-head"), msg = $("#trial-msg"), bar = $("#trial-bar"), note = $("#trial-note");
  const levelInfo = l => { const g = gainAt(l); return `guidance ${l} %` + (l ? ` (k = ${g.k} N/m, b = ${fmt(g.b, 1)} N·s/m)` : " (no force)"); };
  if (ph !== "idle" && tr) head.textContent = `Trial ${tr.n} of ${tr.of} · ${tr.pid} · ${levelInfo(tr.level)}`;
  else if (!S) head.textContent = "Trial";
  else if (S.idx >= S.plan.length) head.textContent = `Session of ${S.pid} complete`;
  else head.textContent = `Next: trial ${S.idx + 1} of ${S.plan.length} · ${S.pid} · ${levelInfo(S.plan[S.idx])}`;
  let text = "", cls = "", prog = 0;
  if (ph === "tostart") { text = "Move the handle to the start point (the filled green dot)."; cls = "wait"; }
  else if (ph === "countdown") { text = `Hold still… ${Math.max(1, Math.ceil(COUNTDOWN_S - (performance.now() - T.cdAt) / 1000))}`; cls = "wait"; }
  else if (ph === "starting") { text = "Starting the recording…"; cls = "wait"; }
  else if (ph === "tracing") { text = tr.shape === "circle" ? "GO: one lap round the circle, back to the start." : "GO: follow the path to the end."; cls = "go"; prog = tr.progress; }
  else if (ph === "saving") { text = "Saving the recording…"; cls = "wait"; prog = tr ? tr.progress : 0; }
  else if (T.msg) { text = T.msg.text; cls = T.msg.cls; }
  else if (!S) text = "Set up a session in card 3, then start the first trial.";
  else if (S.idx >= S.plan.length) text = "All trials done. The results are below.";
  else text = "Ready.";
  msg.textContent = text; msg.className = "trial-msg " + cls;
  bar.style.width = Math.round(prog * 100) + "%";
  const why = ph === "idle" ? trialBlocked(s) : "";
  const done = !S || S.idx >= S.plan.length;
  $("#btn-trial-start").disabled = ph !== "idle" || !!why || done;
  $("#btn-trial-start").textContent = S && !done ? `Start trial ${S.idx + 1}` : "Start trial";
  $("#btn-trial-abort").disabled = ph === "idle" || ph === "saving";
  $("#btn-trial-skip").disabled = ph !== "idle" || done;
  $("#btn-trial-back").disabled = ph !== "idle" || !S || S.idx === 0;
  note.textContent = ph === "idle" ? (why && S && !done ? why : "") :
    ph === "tracing" ? `${Math.round(tr.progress * 100)} % of the path · ${fmt(tr.elapsed, 1)} s of ${tr.limit} s` : "";
  $("#plan").replaceChildren(...(S ? S.plan.map((l, i) => h("span", { class: i < S.idx ? "done" : i === S.idx ? "now" : "", title: `trial ${i + 1}: ${l} %`, text: l + "%" })) : []));
}

// The virtual participant (simulator only): a hand that goes to the start, waits, then follows the path at 3 cm/s
// with a slow, shaky offset of about 7 mm. It never learns, so any improvement comes from the guidance alone.
const PILOT_SPEED = 0.03, PILOT_AMP = 0.007;
function pilotTarget(tNow) {                 // tNow: the engine's (or simulator's) clock, s
  const s = app.S, G = s && geom(s), tr = T.trial;
  if (!G || !tr || T.phase === "idle" || T.phase === "saving") return null;
  if (T.phase !== "tracing") return G.start;
  const el = Math.max(0, tNow - T.goT), L = G.length;
  const sd = Math.min(PILOT_SPEED * el, G.closed ? L + 0.004 : L);
  const p = add(G.xd, mul(G.R, pathPointAt(G.path, sd)));
  const fadeOut = clamp((L - sd) / 0.02, 0.1, 1) * clamp(el / 0.8, 0, 1);
  const wob = (i, f1, f2) => 0.65 * Math.sin(2 * Math.PI * f1 * el + tr.phi[i]) + 0.35 * Math.sin(2 * Math.PI * f2 * el + tr.phi[i + 3]);
  const off = [wob(0, 0.23, 0.61), wob(1, 0.31, 0.83), wob(2, 0.19, 0.47)].map(v => v * PILOT_AMP * fadeOut);
  return add(p, mul(G.R, off));
}
// with the lab engine's own simulator, the same virtual hand is sent as "sim x y z" ten times a second
function pilotLive() {
  const s = app.S;
  if (!live() || !s || !s.sim || !P.pilot || !inControl() || viewOnly()) return;
  const t = pilotTarget(s.t + (performance.now() - app.lastStateAt) / 1000);
  if (t) api("cmd", { cmds: [`sim ${t.map(f5).join(" ")}`] }).catch(() => {});
}

// =========================================================================================== results
let results = [];
async function loadResults() {
  if (!live()) { results = (store.get("track.simresults", []) || []).filter(r => r && r.type === "track-trial"); renderResults(); return; }
  let list;
  try { list = await api("recordings"); } catch { return; }
  results = [];
  (list || []).forEach(r => {
    let j; try { j = JSON.parse(r.notes || ""); } catch { return; }
    if (j && typeof j === "object" && j.type === "track-trial") results.push({ ...j, file: r.name });
  });
  results.sort((a, b) => String(a.saved || "").localeCompare(String(b.saved || "")));
  renderResults();
}
const usable = (r, withTimeouts) => r.status === "done" || (withTimeouts && r.status === "timeout");
function shownResults() {
  const who = $("#res-who").value;
  return results.filter(r => !who || r.participant === who);
}
function renderResults() {
  if (VIEW_TV) { renderTVChart(); return; }
  // participant choice: everyone in the results, plus the current session's participant
  const S = session(), sel = $("#res-who"), had = sel.value || (S ? S.pid : "");
  const people = [...new Set(results.map(r => String(r.participant || "")).concat(S ? [S.pid] : []))].filter(Boolean).sort();
  sel.replaceChildren(h("option", { value: "", text: "everyone" }), ...people.map(p => h("option", { value: p, text: p })));
  sel.value = people.includes(had) ? had : "";
  const rows = shownResults(), withT = $("#res-all").checked;
  const used = rows.filter(r => usable(r, withT));
  dotChart($("#chart-rms"), used.map(r => ({ level: +r.level, v: +r.rms_mm, tip: tipOf(r) })), { unit: "mm" });
  dotChart($("#chart-time"), used.map(r => ({ level: +r.level, v: +r.time_s, tip: tipOf(r) })), { unit: "s" });
  const cols = [["Participant", r => r.participant], ["Trial", r => `${r.trial}/${r.of}`], ["Guidance", r => r.level + " %"], ["k (N/m)", r => r.k],
    ["b (N·s/m)", r => r.b], ["Profile", r => r.shape + (r.plane ? " · " + r.plane : "")], ["RMS error (mm)", r => fmt(+r.rms_mm, 2)],
    ["Max error (mm)", r => fmt(+r.max_mm, 1)], ["Time (s)", r => fmt(+r.time_s, 2)], ["Outside band", r => fmt(+r.outside_pct, 0) + " %"],
    ["Mean |F| (N)", r => fmt(+r.meanF_N, 2)], ["Status", r => STATUS_TEXT[r.status] || r.status]];
  const table = $("#res-table");
  if (!rows.length) { table.replaceChildren(h("tbody", {}, h("tr", {}, h("td", { class: "muted", text: "No trials yet." })))); return; }
  const canGet = !live() || !viewOnly();
  table.replaceChildren(h("thead", {}, h("tr", {}, ...cols.map(c => h("th", { text: c[0] })), h("th", { text: "Recording" }))),
    h("tbody", {}, ...rows.slice().reverse().map(r => h("tr", { class: usable(r, withT) ? "" : "excluded" },
      ...cols.map(([name, f]) => h("td", { class: name === "Status" && r.status !== "done" ? "st-bad" : "", text: String(f(r) ?? "–") })),
      h("td", {}, canGet ? h("button", { class: "btn small", type: "button", text: "CSV", onclick: () => downloadRecording(r.file) }) : "")))));
}
const tipOf = r => `${r.participant} · trial ${r.trial} · ${r.level} %\nRMS ${fmt(+r.rms_mm, 2)} mm · ${fmt(+r.time_s, 1)} s`;
async function downloadRecording(name) {
  if (!live()) {
    const r = app.sim && app.sim.recs.find(x => x.name === name);
    if (!r || !r.csv) { toast("The simulator keeps only the last three recordings in memory.", "bad"); return; }
    download(name, r.csv); return;
  }
  const a = h("a", { href: `api/recordings/${encodeURIComponent(name)}?key=${encodeURIComponent(KEY())}`, download: name });
  document.body.append(a); a.click(); a.remove();
}
function downloadResults() {
  const rows = shownResults();
  if (!rows.length) { toast("No trials to download yet.", "bad"); return; }
  const keys = ["participant", "session", "trial", "of", "level", "k", "b", "w_mm", "cap_mm", "fmax", "shape", "size_mm", "amp_mm", "cycles", "plane",
    "directions", "dir_right", "dir_away", "dir_up", "path_mm", "status", "progress_pct", "time_s", "rms_mm", "mean_mm", "max_mm", "outside_pct", "meanF_N", "peakF_N", "travel_mm", "samples", "sim", "saved", "file"];
  const q = v => { const t = v === undefined || v === null ? "" : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const csv = [keys.join(",")].concat(rows.map(r => keys.map(k => q(r[k])).join(","))).join("\n") + "\n";
  const who = $("#res-who").value;
  download(`path_tracking_results${who ? "_" + who : ""}.csv`, csv);
}

// A dot chart against the guidance level: one hollow ring per trial, the mean per level as filled dots on a line.
function niceMax(v) {
  if (!(v > 0)) return 1;
  const e = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * e >= v) return m * e;
  return 10 * e;
}
function chartLegend() {
  const ring = svg("svg", { width: 14, height: 14, "aria-hidden": "true" }, svg("circle", { class: "tdot", cx: 7, cy: 7, r: 5 }));
  const mean = svg("svg", { width: 28, height: 14, "aria-hidden": "true" }, svg("line", { class: "mean", x1: 1, x2: 27, y1: 7, y2: 7 }), svg("circle", { class: "mdot", cx: 14, cy: 7, r: 5 }));
  return [h("span", {}, ring, "each trial"), h("span", {}, mean, "mean per guidance level")];
}
function dotChart(host, rows, opt) {
  host.replaceChildren();
  rows = rows.filter(r => Number.isFinite(r.level) && Number.isFinite(r.v));
  if (!rows.length) { host.append(h("p", { class: "note", text: "No finished trials yet." })); return; }
  const W = opt.w || 520, H = opt.h || 250, m = { l: 44, r: 16, t: 12, b: 42 };
  const ymax = niceMax(Math.max(...rows.map(r => r.v)) * 1.08), nt = 5;
  const X = l => m.l + clamp(l, 0, 100) / 100 * (W - m.l - m.r), Y = v => H - m.b - v / ymax * (H - m.t - m.b);
  const el = svg("svg", { class: "tchart", viewBox: `0 0 ${W} ${H}`, role: "img" });
  for (let i = 0; i <= nt; i++) {
    const v = ymax * i / nt, y = Y(v);
    el.append(svg("line", { class: i ? "grid" : "axis", x1: m.l, x2: W - m.r, y1: y, y2: y }),
      svg("text", { class: "tick", x: m.l - 7, y: y + 4, "text-anchor": "end", text: (ymax < 10 ? r1(v) : Math.round(v)) + (i === nt ? " " + opt.unit : "") }));
  }
  const levels = [...new Set(rows.map(r => r.level))].sort((a, b) => a - b);
  [...new Set([0, 100, ...levels])].forEach(l => el.append(svg("text", { class: "tick", x: X(l), y: H - m.b + 17, "text-anchor": "middle", text: l + "%" })));
  el.append(svg("text", { class: "ttl", x: (m.l + W - m.r) / 2, y: H - 6, "text-anchor": "middle", text: "guidance level" }));
  const means = levels.map(l => { const vs = rows.filter(r => r.level === l).map(r => r.v); return { level: l, v: vs.reduce((a, b) => a + b, 0) / vs.length, n: vs.length }; });
  if (means.length > 1) el.append(svg("polyline", { class: "mean", points: means.map(p => `${X(p.level)},${Y(p.v)}`).join(" ") }));
  const marks = [];
  const seen = {};
  rows.forEach(r => {
    const k = (seen[r.level] = (seen[r.level] || 0) + 1) - 1, off = (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 6;
    const x = X(r.level) + off, y = Y(r.v);
    el.append(svg("circle", { class: "tdot", cx: x, cy: y, r: 5 }));
    marks.push({ x, y, tip: r.tip });
  });
  means.forEach(p => {
    el.append(svg("circle", { class: "mdot", cx: X(p.level), cy: Y(p.v), r: 5.5 }));
    marks.push({ x: X(p.level), y: Y(p.v), tip: `${p.level} %: mean ${fmt(p.v, opt.unit === "mm" ? 2 : 1)} ${opt.unit}\n(${p.n} trial${p.n > 1 ? "s" : ""})` });
  });
  const tipEl = h("div", { class: "charttip hidden" });
  marks.forEach(mk => el.append(svg("circle", { class: "hit", cx: mk.x, cy: mk.y, r: 11,
    onmouseenter: () => {
      const box = el.getBoundingClientRect(), hb = host.getBoundingClientRect(), k = box.width / W;
      tipEl.replaceChildren(...mk.tip.split("\n").flatMap((t, i) => (i ? [h("br"), t] : [t])));
      tipEl.style.left = (box.left - hb.left + mk.x * k) + "px"; tipEl.style.top = (box.top - hb.top + mk.y * k) + "px";
      tipEl.classList.remove("hidden");
    }, onmouseleave: () => tipEl.classList.add("hidden") })));
  el.setAttribute("aria-label", `${rows.length} trials; mean per level: ` + means.map(p => `${p.level} % ${fmt(p.v, 1)} ${opt.unit}`).join(", "));
  host.style.position = "relative";
  host.append(el, tipEl);
}

// =========================================================================================== drawing
const CAM0 = { az: 0, el: rad(35) };      // from behind the participant, a little above: right is right, away is into the screen
const cam = { az: CAM0.az, el: CAM0.el, zoom: 1 };
let views = [], strip = null;
const UI = VIEW_TV ? 1.4 : 1;
function setupCanvases() {
  views = VIEW_TV ? [{ cv: $("#tv-3d"), kind: "3d" }, { cv: $("#tv-top"), ax: [0, 1], lbl: $("#tv-lbl-top") }, { cv: $("#tv-side"), ax: [0, 2], side: true, lbl: $("#tv-lbl-side") }]
    : [{ cv: $("#cv-3d"), kind: "3d" }, { cv: $("#cv-top"), ax: [0, 1], lbl: $("#lbl-top") }, { cv: $("#cv-side"), ax: [0, 2], side: true, lbl: $("#lbl-side") }];
  strip = VIEW_TV ? $("#tv-err") : $("#cv-err");
  resizeCanvases();
}
function resizeCanvases() {
  const d = window.devicePixelRatio || 1;
  views.map(v => v.cv).concat([strip]).forEach(cv => {
    const r = cv.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) { cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); }
  });
}
window.addEventListener("resize", () => resizeCanvases());

let COL = null, colAt = 0;
function colors() {
  if (!COL || performance.now() - colAt > 1000) {
    colAt = performance.now();
    COL = { bg: css("--surface-1"), grid: css("--grid"), gridMajor: css("--grid-major"), axis: css("--axis"), accent: css("--accent"),
      force: css("--series-2"), path: css("--series-3"), err: css("--series-4"), critical: css("--critical"),
      text: css("--text-primary"), text2: css("--text-secondary"), muted: css("--text-muted") };
  }
  return COL;
}
function viewFrame(s, G, pad = 0.03) {
  const c = G ? G.xd : (s && vec3(s.x)) || [0, 0, 0];
  return { c, half: (G ? Math.max(0.05, G.ext + pad) : 0.08) / cam.zoom };
}
function polyline(g, pts, proj) {
  g.beginPath();
  pts.forEach((p, i) => { const q = proj(p); if (i) g.lineTo(q[0], q[1]); else g.moveTo(q[0], q[1]); });
  g.stroke();
}
function arrowPx(g, p0, p1, color, width, head) {
  g.strokeStyle = g.fillStyle = color; g.lineWidth = width;
  g.beginPath(); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); g.stroke();
  if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 2) return;
  const a = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  g.beginPath(); g.moveTo(p1[0], p1[1]);
  g.lineTo(p1[0] - head * Math.cos(a - 0.45), p1[1] - head * Math.sin(a - 0.45));
  g.lineTo(p1[0] - head * Math.cos(a + 0.45), p1[1] - head * Math.sin(a + 0.45));
  g.closePath(); g.fill();
}
function disc(g, p, r, fill, ring) {
  g.beginPath(); g.arc(p[0], p[1], r, 0, 2 * Math.PI);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (ring) { g.strokeStyle = ring; g.stroke(); }
}
// Everything both kinds of view draw: the path and its free band, start and end, trail, error, force and handle.
// proj maps a world point to canvas pixels; sc is pixels per metre (both views are orthographic, so the free band
// is exactly a line 2 w wide).
function drawScene(g, proj, sc, s, G, d, opt) {
  const C = colors();
  g.lineJoin = "round"; g.lineCap = "round";
  if (G) {
    if (opt.floor) { g.strokeStyle = C.gridMajor; g.lineWidth = 2 * d; polyline(g, G.W, opt.floor); }   // its shadow on the floor
    if (G.w > 0) { g.globalAlpha = 0.22; g.strokeStyle = C.path; g.lineWidth = Math.max(2 * d, 2 * G.w * sc); polyline(g, G.W, proj); g.globalAlpha = 1; }
    g.strokeStyle = C.path; g.lineWidth = 2.5 * d; polyline(g, G.W, proj);
    const ps = proj(G.start);
    g.lineWidth = 2 * d; disc(g, ps, 6.5 * d, C.path, C.bg);
    g.font = `${12 * d}px system-ui`; g.fillStyle = C.text2;
    g.fillText("start", ps[0] + 9 * d, ps[1] - 8 * d);
    if (!G.closed) {
      const pe = proj(G.end);
      g.lineWidth = 2.5 * d; disc(g, pe, 6.5 * d, C.bg, C.path);
      g.fillStyle = C.text2; g.fillText("end", pe[0] + 9 * d, pe[1] - 8 * d);
    } else {                                         // which way round: an arrow along the circle at the start
      const t = sub(G.W[1], G.W[0]), tl = norm3(t);
      if (tl > 0) arrowPx(g, ps, proj(add(G.start, scale(t, 0.02 / tl))), C.path, 2.5 * d, 9 * d);
    }
  }
  if (!s || !s.cal || !vec3(s.x)) {
    g.fillStyle = C.critical; g.font = `${14 * d}px system-ui`; g.fillText(s && s.connected === false ? "no device" : "not calibrated: no position yet", 10 * d, 22 * d);
    return;
  }
  if (trail.length > 1) { g.strokeStyle = C.accent; g.globalAlpha = trailRec ? 0.55 : 0.3; g.lineWidth = 1.5 * d; polyline(g, trail, proj); g.globalAlpha = 1; }
  const px = proj(s.x);
  if (opt.floor) {                                   // drop line to the floor: where the handle is in depth
    const pf = opt.floor(s.x);
    g.strokeStyle = C.muted; g.lineWidth = 1 * d; g.setLineDash([3 * d, 3 * d]);
    g.beginPath(); g.moveTo(px[0], px[1]); g.lineTo(pf[0], pf[1]); g.stroke(); g.setLineDash([]);
    disc(g, pf, 3 * d, C.muted);
  }
  if (G && vec3(s.e)) {                              // error: to the nearest point of the path, x + R e
    const cw = proj(add(s.x, mul(G.R, s.e)));
    g.strokeStyle = C.err; g.lineWidth = 2 * d; g.setLineDash([5 * d, 4 * d]);
    g.beginPath(); g.moveTo(px[0], px[1]); g.lineTo(cw[0], cw[1]); g.stroke(); g.setLineDash([]);
    disc(g, cw, 3.5 * d, C.err);
  }
  const f = vec3(s.f) || [0, 0, 0];
  if (norm3(f) > 0.02) arrowPx(g, px, proj(add(s.x, scale(f, 0.02))), C.force, 3 * d, 10 * d);
  const off = opt.inView && !opt.inView(px);
  const pc = off ? opt.inView(px, true) : px;
  g.lineWidth = 2 * d; disc(g, pc, 7 * d, off ? null : C.accent, off ? C.accent : C.bg);
  if (off) { g.fillStyle = C.text2; g.font = `${11 * d}px system-ui`; g.fillText("handle out of view", 8 * d, 18 * d); }
}
function draw2D(cv, ax, s, G) {
  const g = cv.getContext("2d"), W = cv.width, H = cv.height, d = (window.devicePixelRatio || 1) * UI, C = colors();
  if (!W || !H) return;
  // drawn in the participant's frame: a device point p is at toP(p)
  const [a, b] = ax, vf = viewFrame(s, G), half = vf.half, c = toP(vf.c), sc = Math.min(W, H) / (2 * half);
  const proj = p => { const q = toP(p); return [W / 2 + (q[a] - c[a]) * sc, H / 2 - (q[b] - c[b]) * sc]; };
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  const ha = W / 2 / sc, hb = H / 2 / sc;
  [[0.01, C.grid], [0.05, C.gridMajor]].forEach(([step, col]) => {
    if (step * sc < 5) return;
    g.strokeStyle = col; g.lineWidth = 1; g.beginPath();
    for (let v = Math.ceil((c[a] - ha) / step) * step; v <= c[a] + ha; v += step) { const x = W / 2 + (v - c[a]) * sc; g.moveTo(x, 0); g.lineTo(x, H); }
    for (let v = Math.ceil((c[b] - hb) / step) * step; v <= c[b] + hb; v += step) { const y = H / 2 - (v - c[b]) * sc; g.moveTo(0, y); g.lineTo(W, y); }
    g.stroke();
  });
  g.font = `${11 * d}px system-ui`; g.fillStyle = C.muted; g.fillText("grid: 1 cm", 6 * d, H - 6 * d);
  const m = 8 * d;
  const inView = (p, clampIt) => clampIt ? [clamp(p[0], m, W - m), clamp(p[1], m, H - m)] : p[0] >= 0 && p[0] <= W && p[1] >= 0 && p[1] <= H;
  drawScene(g, proj, sc, s, G, d, { inView });
}
function draw3D(cv, s, G) {
  const g = cv.getContext("2d"), W = cv.width, H = cv.height, d = (window.devicePixelRatio || 1) * UI, C = colors();
  if (!W || !H) return;
  const vf = viewFrame(s, G, 0.015), half = vf.half, c = toP(vf.c), sc = Math.min(W, H) / (2 * half);
  const ca = Math.cos(cam.az), sa = Math.sin(cam.az), ce = Math.cos(cam.el), se = Math.sin(cam.el);
  // projQ: a point in the participant's frame (right, away, up); proj: a device point
  const projQ = q => { const dx = q[0] - c[0], dy = q[1] - c[1], dz = q[2] - c[2];
    const x1 = ca * dx + sa * dy, y1 = -sa * dx + ca * dy; return [W / 2 + x1 * sc, H / 2 - (dz * ce + y1 * se) * sc]; };
  const proj = p => projQ(toP(p));
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  // the floor: a grid 3 cm below the lowest point of the path (below in the participant's frame)
  const zf = (G ? Math.min(...G.W.map(p => toP(p)[2])) : c[2]) - 0.03, gh = Math.ceil(half * 1.1 / 0.01) * 0.01;
  [[0.01, C.grid], [0.05, C.gridMajor]].forEach(([step, col]) => {
    if (step * sc * Math.max(0.3, se) < 5) return;
    g.strokeStyle = col; g.lineWidth = 1; g.beginPath();
    for (let v = Math.ceil((c[0] - gh) / step) * step; v <= c[0] + gh + 1e-9; v += step) {
      const p0 = projQ([v, c[1] - gh, zf]), p1 = projQ([v, c[1] + gh, zf]); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); }
    for (let v = Math.ceil((c[1] - gh) / step) * step; v <= c[1] + gh + 1e-9; v += step) {
      const p0 = projQ([c[0] - gh, v, zf]), p1 = projQ([c[0] + gh, v, zf]); g.moveTo(p0[0], p0[1]); g.lineTo(p1[0], p1[1]); }
    g.stroke();
  });
  drawScene(g, proj, sc, s, G, d, { floor: p => { const q = toP(p); return projQ([q[0], q[1], zf]); } });
  // axes, bottom left (the participant's right, away and up once their directions are set)
  const o = [34 * d, H - 30 * d], o3 = projQ(c);
  AX_WORDS().forEach((name, i) => {
    const e = [0, 0, 0]; e[i] = 1;
    const p = projQ(add(c, e)), v = [p[0] - o3[0], p[1] - o3[1]], L = Math.hypot(v[0], v[1]);
    if (L < 1e-9) return;
    const tip = [o[0] + v[0] / L * 22 * d * Math.min(1, L / sc), o[1] + v[1] / L * 22 * d * Math.min(1, L / sc)];
    arrowPx(g, o, tip, C.muted, 1.5 * d, 6 * d);
    g.fillStyle = C.text2; g.font = `${12 * d}px system-ui`;
    if (i === 2) { const ta = g.textAlign; g.textAlign = "right"; g.fillText(name, tip[0] - 4 * d, tip[1] + 4 * d); g.textAlign = ta; }
    else g.fillText(name, tip[0] + 3 * d, tip[1] - 3 * d);
  });
  g.fillStyle = C.muted; g.font = `${11 * d}px system-ui`; g.fillText("grid: 1 cm, under the path", W - 160 * d, H - 8 * d);
}
function drawStrip(cv, s, G) {
  const g = cv.getContext("2d"), W = cv.width, H = cv.height, d = (window.devicePixelRatio || 1) * UI, C = colors();
  if (!W || !H) return;
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  const m = { l: 40 * d, r: 10 * d, t: 8 * d, b: 18 * d };
  const tNow = s ? s.t : 0, maxv = errHist.reduce((a, p) => Math.max(a, p[1]), 0);
  const ymax = Math.max(10, Math.ceil(maxv / 5) * 5), step = ymax <= 20 ? 5 : ymax <= 50 ? 10 : 25;
  const X = t => m.l + (1 - (tNow - t) / 10) * (W - m.l - m.r), Y = v => H - m.b - Math.min(v, ymax) / ymax * (H - m.t - m.b);
  g.font = `${11 * d}px system-ui`; g.lineWidth = 1;
  for (let v = 0; v <= ymax; v += step) {
    g.strokeStyle = v ? C.grid : C.axis; g.beginPath(); g.moveTo(m.l, Y(v)); g.lineTo(W - m.r, Y(v)); g.stroke();
    g.fillStyle = C.muted; g.textAlign = "right"; g.fillText(v + (v === ymax - (ymax % step) ? " mm" : ""), m.l - 5 * d, Y(v) + 4 * d);
  }
  g.textAlign = "left"; g.fillText("10 s ago", m.l, H - 4 * d); g.textAlign = "right"; g.fillText("now", W - m.r, H - 4 * d); g.textAlign = "left";
  if (!G) { g.fillStyle = C.text2; g.fillText("the device is not running a path", m.l + 8 * d, m.t + 14 * d); return; }
  g.strokeStyle = C.path; g.lineWidth = 1.5 * d; g.setLineDash([5 * d, 4 * d]);
  g.beginPath(); g.moveTo(m.l, Y(G.w * 1000)); g.lineTo(W - m.r, Y(G.w * 1000)); g.stroke(); g.setLineDash([]);
  if (errHist.length > 1) {
    g.strokeStyle = C.err; g.lineWidth = 2 * d; g.lineJoin = "round"; g.beginPath();
    errHist.forEach(([t, v], i) => (i ? g.lineTo(X(t), Y(v)) : g.moveTo(X(t), Y(v))));
    g.stroke();
  }
}
function setupViewInput() {
  // 3D: drag to turn the view, double-click to reset it
  const cv3 = VIEW_TV ? null : $("#cv-3d");
  if (cv3) {
    let last = null;
    cv3.addEventListener("pointerdown", e => { last = [e.clientX, e.clientY]; cv3.setPointerCapture(e.pointerId); });
    cv3.addEventListener("pointermove", e => { if (!last) return; cam.az += (e.clientX - last[0]) * 0.01; cam.el = clamp(cam.el + (e.clientY - last[1]) * 0.01, -0.2, Math.PI / 2); last = [e.clientX, e.clientY]; });
    cv3.addEventListener("pointerup", () => (last = null));
    cv3.addEventListener("dblclick", () => { cam.az = CAM0.az; cam.el = CAM0.el; cam.zoom = 1; });
  }
  // top and side views: in a simulator, drag to move the virtual hand
  [["#cv-top", 1], ["#cv-side", 2]].forEach(([sel, vi]) => {
    const cv = $(sel);
    let down = false, lastSent = 0;
    const move = ev => {
      if (!simulated() || !inControl()) return;
      if (P.pilot && T.phase !== "idle") { toast("The virtual participant is doing this trial (card 3).", "info"); return; }
      const [a, b] = views[vi].ax;           // the view's axes in the participant's frame
      const s = app.S || {}, G = geom(s), vf = viewFrame(s, G), half = vf.half, c = toP(vf.c), r = cv.getBoundingClientRect();
      const sc = Math.min(r.width, r.height) / (2 * half);
      const q = toP(vec3(s.x) || [0, 0, 0]);
      q[a] = c[a] + (ev.clientX - r.left - r.width / 2) / sc; q[b] = c[b] - (ev.clientY - r.top - r.height / 2) / sc;
      const p = fromP(q);
      const now = performance.now();
      if (!live()) app.sim.handle(`sim ${p.map(f5).join(" ")}`);
      else if (now - lastSent > 60) { lastSent = now; api("cmd", { cmds: [`sim ${p.map(f5).join(" ")}`] }).catch(() => {}); }
    };
    cv.addEventListener("pointerdown", ev => { down = true; cv.setPointerCapture(ev.pointerId); move(ev); });
    cv.addEventListener("pointermove", ev => { if (down) move(ev); });
    cv.addEventListener("pointerup", () => (down = false));
  });
}

// =========================================================================================== tiles and frame
function tiles(host, list) {
  if (host.childElementCount !== list.length) host.replaceChildren(...list.map(() => h("div", { class: "tile" }, h("div", { class: "k" }), h("div", { class: "v" }), h("div", { class: "s" }))));
  list.forEach((t, i) => {
    const el = host.children[i];
    el.children[0].textContent = t.k;
    el.children[1].replaceChildren(t.v, t.u ? h("small", { text: t.u }) : "");
    el.children[2].textContent = t.s || "";
  });
}
function liveTiles(s, G) {
  const ok = s.cal && vec3(s.x), d = G && ok && num(s.path_d) !== null ? s.path_d : null, f = vec3(s.f) || [0, 0, 0];
  const par = s.par || {};
  const err = { k: "Error from the path", v: d === null ? "–" : fmt(d * 1000, 1), u: d === null ? "" : "mm",
    s: d === null ? (G ? "" : "no path running") : d <= G.w ? "inside the free band" : `${fmt((d - G.w) * 1000, 1)} mm into the wall` };
  const force = { k: "Force on the hand", v: fmt(norm3(f), 2), u: "N", s: s.on ? `limit ${fmt(num(par.fmax_now) ?? P.fmax, 1)} N` : "forces off" };
  return [err, force];
}
let lastSlow = 0;
function frame(s, G) {
  views.forEach(v => {
    if (v.kind === "3d") { draw3D(v.cv, s, G); return; }
    if (v.side) v.ax = sideAxes(G);
    draw2D(v.cv, v.ax, s, G);
    const t = viewLabel(v.ax);
    if (v.lbl && v.lblText !== t) { v.lblText = t; v.lbl.textContent = t; }
  });
  if (strip) drawStrip(strip, s, G);
  const now = performance.now();
  if (now - lastSlow < 120) return;
  lastSlow = now;
  if (VIEW_TV) { renderTV(s, G); return; }
  if (now - lastChips > 250) { renderChips(); lastChips = now; }
  renderForceButton(s);
  const tr = T.trial, ph = T.phase, k = num((s.par || {}).k_now && s.par.k_now[0]);
  const lvl = ph !== "idle" && tr ? tr.level : P.level;
  tiles($("#tiles"), [...liveTiles(s, G),
    { k: "Guidance", v: String(lvl), u: "%", s: k !== null ? `k now ${Math.round(k)} N/m` : "" },
    ph === "tracing" || ph === "saving" ? { k: "Trial " + tr.n, v: String(Math.round(tr.progress * 100)), u: "%", s: `${fmt(tr.elapsed, 1)} s` }
      : { k: "Trial", v: ph === "idle" ? "–" : ph === "countdown" ? String(Math.max(1, Math.ceil(COUNTDOWN_S - (now - T.cdAt) / 1000))) : "…", s: ph === "idle" ? "not running" : "getting ready" }]);
  renderTrial();
  if (!app._bannerAt || now - app._bannerAt > 1000) { app._bannerAt = now; renderModeBanner(); renderControlsLight(); }
}
// the parts of the settings that depend on the live state (control, handle position), once a second
function renderControlsLight() {
  const you = inControl();
  if (app._ctlWas !== you || app._phaseWas !== T.phase) { app._ctlWas = you; app._phaseWas = T.phase; renderControls(); }
  else {
    const s = app.S || {}, far = s.cal && vec3(s.x) ? dist(s.x, P.xd) : null;
    if ((far !== null && far > 0.08) !== app._farWas) { app._farWas = far !== null && far > 0.08; renderControls(); }
  }
  $("#row-pilot").classList.toggle("hidden", !simulated());
}

// =========================================================================================== TV
const LABEL_RE = /^track_([A-Za-z0-9-]+)_t(\d+)_g(\d+)_(line|sine|circle)$/;
function renderTV(s, G) {
  const par = s.par || {}, m = s.rec ? LABEL_RE.exec(s.rec_label || "") : null;
  const k = vec3(par.k_now) ? par.k_now[0] : vec3(par.k) ? par.k[0] : null, b = vec3(par.b) ? par.b[0] : null;
  const title = $("#tv-title");
  const who = m ? m[1] : tvState.pid;
  title.replaceChildren("Path tracking" + (who ? " · " + who : ""),
    h("small", { text: G ? `${profileText(par.path.shape, +par.path.a, +par.path.b, +par.path.c)}, ${planeText(G.rpy)}` : "the device is not running a path right now" }));
  tiles($("#tv-tiles"), [...liveTiles(s, G),
    { k: "Guidance", v: m ? m[3] : "–", u: m ? "%" : "", s: k !== null ? `k = ${Math.round(k)} N/m, b = ${fmt(b, 1)} N·s/m` : "" },
    m ? { k: "Trial " + +m[2], v: fmt(s.rec_s, 1), u: "s", s: "recording" } : { k: "Trial", v: "–", s: "between trials" }]);
  if (s.last_file !== tvState.lastFile) {                     // a new recording: its numbers arrive just after it
    tvState.lastFile = s.last_file;
    [1500, 4000].forEach(t => setTimeout(loadTVResults, t));
  }
}
const tvState = { pid: "", lastFile: undefined };
async function loadTVResults() {
  if (!live()) { results = (store.get("track.simresults", []) || []).filter(r => r && r.type === "track-trial"); }
  else {
    let list; try { list = await api("recordings"); } catch { return; }
    results = [];
    (list || []).forEach(r => { let j; try { j = JSON.parse(r.notes || ""); } catch { return; } if (j && j.type === "track-trial") results.push({ ...j, file: r.name }); });
    results.sort((a, b) => String(a.saved || "").localeCompare(String(b.saved || "")));
  }
  renderTVChart();
}
function renderTVChart() {
  const last = results[results.length - 1];
  tvState.pid = last ? String(last.participant || "") : "";
  const rows = results.filter(r => r.participant === tvState.pid && usable(r, false));
  $("#tv-chart-title").textContent = "Tracking error (RMS, mm) vs guidance" + (tvState.pid ? " · " + tvState.pid : "");
  const host = $("#tv-chart"), hh = host.getBoundingClientRect();
  dotChart(host, rows.map(r => ({ level: +r.level, v: +r.rms_mm, tip: tipOf(r) })), { unit: "mm", w: 340, h: hh.width > 0 ? clamp(Math.round(340 * hh.height / hh.width), 160, 300) : 220 });
}

// =========================================================================================== leaving the page
document.addEventListener("visibilitychange", () => {
  if (VIEW_TV) return;
  const s = app.S || {};
  if (document.hidden && live() && inControl()) {
    clearTimeout(app._autoTimer);                       // no next trial starts while nobody watches this page
    app._forceConfirmed = false;                        // the operator looked away: the checklist again
    if (T.phase === "tostart" || T.phase === "countdown") { T.phase = "idle"; T.msg = { text: "Trial cancelled: the page went to the background.", cls: "bad" }; }
    else if (T.phase === "starting" || T.phase === "tracing") endTrial("aborted");
    if (s.on || app._switchingOn) { send("forces 0", true); app._hiddenOff = true; }
  }
  if (!document.hidden && app._hiddenOff) { app._hiddenOff = false; toast("Forces were switched off because this page was in the background. Switch them on again when the participant holds the handle.", "bad"); }
});
window.addEventListener("pagehide", () => {
  if (VIEW_TV || !live() || !inControl()) return;
  const post = (path, body) => {
    try { fetch(`api/${path}?client=${CLIENT}`, { method: "POST", keepalive: true, headers: { "X-Lab-Key": KEY(), "Content-Type": "application/json" },
      body: JSON.stringify({ client: CLIENT, name: myName(), ...body }) }).catch(() => {}); } catch {}
  };
  if ((app.S || {}).on) post("stop", {});
  if ((app.S || {}).rec && T.phase !== "idle") post("cmd", { cmds: ["rec stop"] });
  post("control", { action: "release" });
});

// =========================================================================================== init
async function takeOrRelease() {
  const c = (app.S && app.S.control) || {};
  if (c.you) {
    if (T.phase !== "idle" && T.phase !== "saving") { toast("Finish or abort the trial first.", "bad"); return; }
    app._releasing = true; await api("control", { action: "release" }).catch(e => { app._releasing = false; toast(e.message, "bad"); }); return;
  }
  if (viewOnly()) { toast("This is a watch-only link. To drive the device, open the full lab link from your instructor.", "bad"); return; }
  if (!myName()) {
    const inp = h("input", { type: "text", placeholder: "First name", maxlength: "40" });
    const ok = await modal("Your name", h("div", {}, h("p", { class: "note", text: "Shown to others while you drive the device." }), inp),
      [{ label: "Cancel", value: false }, { label: "OK", cls: "primary", value: true }]);
    if (!ok || !inp.value.trim()) return;
    $("#my-name").value = inp.value.trim(); store.set("name", inp.value.trim());
  }
  try { await api("control", { action: "take" }); }
  catch (e) { toast(e.status === 409 ? `${(e.body && e.body.holder) || "Someone"} is driving the device right now. Ask them to release control.` : e.message, "bad"); return; }
  if (app.S) app.S.control = { ...(app.S.control || {}), you: true, holder: myName() };
  app._wasYou = true; app._tookAt = performance.now(); app._forceConfirmed = false;
  let off = "";
  if ((app.S || {}).on && (await send("forces 0"))) off = " Forces were still on from the previous driver, so they were switched off.";
  const s0 = app.S || {};
  if (s0.rec && /^track_/.test(s0.rec_label || "") && T.phase === "idle" && (await send("rec stop", true)))
    off += ` A trial recording from before (${s0.rec_label}) was still running: it is stopped now and does not count.`;
  renderControls();
  if (!engineHasPath()) { toast("You are in control, but the lab engine has no path scenario (it is older than this page)." + off, "bad", 5000); return; }
  if (await send(scenarioCommands(P.level))) toast("You are in control: the device now runs this page's path. Forces stay off until you switch them on." + off, "info", 5000);
  else toast(`You are in control, but the device did not accept this page's path (${app.lastSendError}).` + off, "bad", 5000);
}
(async function init() {
  if (VIEW_TV) document.body.classList.add("tv");
  await connect();
  setupCanvases();
  if (!VIEW_TV) {
    $("#my-name").value = store.get("name", "");
    $("#my-name").addEventListener("change", e => { store.set("name", e.target.value.trim()); app._forceConfirmed = false; });
    $("#control-btn").addEventListener("click", takeOrRelease);
    $("#btn-stop").addEventListener("click", stopForces);
    $$("[data-legend]").forEach(el => el.replaceChildren(...chartLegend()));
    buildControls(); updateFrameUI(); renderModeBanner(); renderChips();
    if (app.mode !== "needkey") loadResults();
  } else {
    $$("[data-legend]").forEach(el => el.replaceChildren(...chartLegend()));
    loadTVResults();
    setInterval(loadTVResults, 15000);
  }
  startStream();
  setTimeout(resizeCanvases, 50);
})();
})();
