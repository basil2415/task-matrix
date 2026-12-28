/** DOM + API helpers. Never use innerHTML with data: build nodes with h(). */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "class") el.className = v;
    else if (k === "value" || k === "checked" || k === "selected") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  if (tag === "select" && props?.value != null) el.value = props.value; // options exist now
  return el;
}

export async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: method === "GET" ? {} : { "Content-Type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "/api/login") location.reload();
    throw new Error(data.error || "HTTP " + res.status);
  }
  return data;
}

export function toast(message, kind = "ok") {
  const el = h("div", { class: "toast " + kind }, message);
  document.getElementById("toasts").append(el);
  setTimeout(() => el.remove(), 4500);
}

/** modal(title, contentNode) -> { close() } */
export function modal(title, content) {
  const d = h("dialog", {}, h("div", { class: "toolbar" }, h("h3", {}, title), h("span", { class: "spacer" }), h("button", { type: "button", onClick: () => d.close() }, "✕")), content);
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
  return { close: () => d.close() };
}

export const field = (label, control) => h("label", { class: "field" }, h("span", {}, label), control);
