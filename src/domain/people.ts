/** A name as it is looked for: without accents or capitals. */
export const nameKey = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** What was typed, word by word: each one has to be somewhere in the name. */
export const nameWords = (query: string) => nameKey(query).split(/\s+/).filter(Boolean).slice(0, 8);
