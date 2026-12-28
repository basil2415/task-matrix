/** Shared bits of the correspondence and decisions pages. */
import { h } from "../ui.js";
import { t, label } from "../i18n.js";

export const KINDS = { letter_in: ["خطاب وارد", "Incoming letter"], letter_out: ["خطاب صادر", "Outgoing letter"], decision_in: ["قرار وارد", "Incoming decision"], decision_out: ["قرار صادر", "Outgoing decision"] };
export const kindName = (kind) => label(KINDS, kind);
export const partyLabel = (kind) => (kind.endsWith("_in") ? t("من (الجهة)", "From (party)") : t("إلى (الجهة)", "To (party)"));
export const numberText = (n) => h("bdi", { dir: "ltr" }, n);

/** where one person stands on one letter */
export const receiptTag = ({ seen_at, ack_at }) => (ack_at
  ? h("span", { class: "tag done" }, t("أقرّ بالاستلام", "Acknowledged"))
  : seen_at ? h("span", { class: "tag progress" }, t("اطّلع", "Seen")) : h("span", { class: "tag" }, t("لم يطّلع", "Not opened")));
