/** How many of how many, for tables, with a text for one: `t` and its variables. */
export function rowsText(shown: number, total: number): [string, Record<string, number>] {
  if (shown !== total)
    return [total === 1 ? "{n} de 1 fila" : "{n} de {m} filas", { n: shown, m: total }];
  return total === 1 ? ["1 fila", {}] : ["{n} filas", { n: total }];
}
