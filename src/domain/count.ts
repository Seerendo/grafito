/** How many of how many, for tables, with a text for one: `t` and its variables. */
export function rowsText(shown: number, total: number): [string, Record<string, number>] {
  if (shown !== total)
    return [total === 1 ? "{n} de 1 fila" : "{n} de {m} filas", { n: shown, m: total }];
  return total === 1 ? ["1 fila", {}] : ["{n} filas", { n: total }];
}

/** How many signatures a PDF has, with a text for one and for none. */
export function signedText(count: number): [string, Record<string, number>] {
  if (count === 0) return ["Sin firmas", {}];
  return count === 1 ? ["1 firmada", {}] : ["{n} firmadas", { n: count }];
}

/** How many signatures are still asked for, with a text for one. */
export function pendingText(count: number): [string, Record<string, number>] {
  return count === 1 ? ["1 pendiente", {}] : ["{n} pendientes", { n: count }];
}
