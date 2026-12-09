// A returned, uncalled bet may appear in results but is not a pot win.
export function potWinnerNames(results = []) {
  return results.filter(result =>
    (result.wonAmount ?? ((result.amount ?? 0) - (result.returnedAmount ?? 0))) > 0
  ).map(result => result.name).filter(Boolean);
}
