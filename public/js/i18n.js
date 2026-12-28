/** t("Arabic", "English") — Arabic is the default language. */
export let lang = (() => { try { return localStorage.getItem("lang") || "ar"; } catch { return "ar"; } })();
export const t = (ar, en) => (lang === "en" ? en : ar);
export function setLang(next) {
  lang = next;
  try { localStorage.setItem("lang", next); } catch { /* private window */ }
  applyDir();
}
export function applyDir() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "en" ? "ltr" : "rtl";
}
export const STATUS = { notstarted: ["لم تبدأ", "Not started"], progress: ["قيد التنفيذ", "In progress"], done: ["منفذ", "Done"], delayed: ["متأخر", "Delayed"] };
export const PRIORITY = { urgent: ["عاجل", "Urgent"], high: ["عالية", "High"], medium: ["متوسطة", "Medium"], low: ["منخفضة", "Low"] };
export const label = (map, k) => (map[k] ? t(...map[k]) : k);
export const displayStatus = (task) => (task.status !== "done" && task.due_date && task.due_date < new Date().toLocaleDateString("sv") ? "delayed" : task.status);
