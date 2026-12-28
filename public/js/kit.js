/** Shared visual helpers: icons, KPI tiles, donut chart, Arabic numbers and dates. */
import { h } from "./ui.js";
import { lang } from "./i18n.js";

const ICONS = {
  overview: "M4 4h7v7H4zM13 4h7v4h-7zM13 11h7v9h-7zM4 14h7v6H4z",
  matrix: "M11 6h9M11 12h9M11 18h9M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17",
  kanban: "M4 4h16v16H4zM9 8v8M15 8v4",
  mine: "M13 6h7M13 12h7M13 18h7M4 5h5v5H4zM4 14h5v5H4z",
  plan: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  meetings: "M4 6h16v14H4zM4 10h16M8 3v5M16 3v5",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  mail: "M4 5h16v14H4zM4 7l8 6 8-6",
  gavel: "M13 4l7 7M10 7l7 7M12 5l-5 5 4 4 5-5M9 12l-6 6 2 2 6-6",
  chart: "M4 20V10M10 20V4M16 20v-7M21 20H3",
  history: "M4 12a8 8 0 1 0 2.5-5.8L4 8M4 3v5h5M12 8v4l3 2",
  layers: "M12 3l9 5-9 5-9-5zM3 13l9 5 9-5",
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20a6 6 0 0 1 12 0M16 5a3 3 0 0 1 0 6M18 20a6 6 0 0 0-2-4.5",
  lock: "M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18",
  out: "M10 4H5v16h5M15 8l4 4-4 4M19 12H9",
  crown: "M4 8l4 4 4-7 4 7 4-4-2 11H6z",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  check: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12l3 3 5-6",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  alert: "M12 4l9 16H3zM12 10v4M12 17h.01",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  bolt: "M13 3L5 14h6l-1 7 8-11h-6z",
  trend: "M3 17l6-6 4 4 8-8M15 7h6v6",
  plus: "M12 5v14M5 12h14",
  edit: "M4 20l1-4L16 5l3 3L8 19zM14 7l3 3",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5",
  key: "M8 19a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 12l9-9M17 6l3 3",
  eyeOff: "M3 3l18 18M10 6c6-1 10 6 10 6a18 18 0 0 1-3 3.5M6.500 8C4 10 2 12 2 12s4 7 10 7c1.500 0 3-.5 4-1",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM16 16l5 5",
  print: "M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7z",
  download: "M12 4v11M7 11l5 5 5-5M5 20h14",
  upload: "M12 16V5M7 9l5-5 5 5M5 20h14",
  archive: "M3 5h18v4H3zM5 9v11h14V9M10 13h4",
  inbox: "M17 7L7 17M7 9v8h8",
  outbox: "M7 17L17 7M9 7h8v8",
  clip: "M19 11l-8 8a5 5 0 0 1-7-7l9-9a3.500 3.500 0 0 1 5 5l-9 9a2 2 0 0 1-3-3l8-8",
  chevron: "M6 9l6 6 6-6",
};

export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "ic");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", ICONS[name] || ICONS.target);
  svg.append(path);
  return svg;
}

/** number in the UI language's digits */
export const num = (n) => new Intl.NumberFormat(lang === "en" ? "en" : "ar-EG").format(n);
export const percent = (n) => (lang === "en" ? num(n) + "%" : "%" + num(n));
/** "2026-08-04" or ISO timestamp -> ٠٤‏/٠٨‏/٢٠٢٦; "—" when empty */
export const fdate = (iso) => (iso ? new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "ar-EG", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }).format(new Date(String(iso).slice(0, 10))) : "—");

/** color: blue | green | amber | red */
export const kpi = (color, iconName, value, text) =>
  h("div", { class: "kpi " + color }, h("span", { class: "kpi-icon" }, icon(iconName)), h("div", {}, h("b", {}, value), h("span", {}, text)));

/** segments: [[value, cssColor], ...]; big/small: centre text */
export function donut(segments, big = "", small = "") {
  const ns = "http://www.w3.org/2000/svg";
  const make = (tag, attrs, text) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    if (text) el.textContent = text;
    return el;
  };
  const r = 80, len = 2 * Math.PI * r;
  const svg = make("svg", { viewBox: "0 0 200 200", class: "donut", role: "img", "aria-label": `${big} ${small}`.trim() });
  svg.append(make("circle", { cx: 100, cy: 100, r, fill: "none", stroke: "#1b2a4a14", "stroke-width": 22 }));
  const total = segments.reduce((s, [v]) => s + v, 0);
  let at = 0;
  for (const [value, color] of segments) {
    if (!value) continue;
    const part = (value / total) * len;
    svg.append(make("circle", { cx: 100, cy: 100, r, fill: "none", stroke: color, "stroke-width": 22, "stroke-dasharray": `${part} ${len - part}`, "stroke-dashoffset": -at, transform: "rotate(-90 100 100)" }));
    at += part;
  }
  if (big) svg.append(make("text", { x: 100, y: 104, "font-size": 34 }, big));
  if (small) svg.append(make("text", { x: 100, y: 128, "font-size": 14, opacity: ".6" }, small));
  return svg;
}
