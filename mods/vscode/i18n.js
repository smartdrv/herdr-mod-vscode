// The mod's language. The code holds the English text, which is also the key of its translation in ru.js.
// The person chooses in Settings > Look: the layout's "language" option, English by default.
import { layoutOptions } from "herdr";
import { RU } from "./ru.js";

const TEXTS = { ru: RU };

export const lang = () => (TEXTS[layoutOptions().language] ? layoutOptions().language : "en");

// tr("Delete “{0}”?", name). Ask when the text is shown, not when a module loads: the language can change.
export function tr(text, ...values) {
  const out = TEXTS[lang()]?.[text] ?? text;
  return values.length ? out.replace(/\{(\d)\}/g, (_, i) => values[i]) : out;
}
