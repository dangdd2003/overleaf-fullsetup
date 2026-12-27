// Whole credits rounded to the nearest, grouped for the given locale.
export function formatCreditBalance(credits: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
    credits
  )
}

// Exact credit amounts, such as ledger entries, which can be fractions.
export function formatCreditAmount(credits: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(
    credits
  )
}

// Whole figures that add up: the monthly ones are derived from the rounded
// total and wallet, because rounding each balance on its own can be 1 off.
export function shownCredits(balance: {
  allowance: number | null
  bonus: number
  used: number
  monthlyRemaining?: number | null
  topUpRemaining?: number
  remaining: number | null
}) {
  const limit = Math.round((balance.allowance ?? 0) + balance.bonus)
  const topUpRemaining = Math.round(balance.topUpRemaining ?? 0)
  const remaining = Math.round(balance.remaining ?? 0)
  const monthlyRemaining = remaining - topUpRemaining
  // With nothing left, `used` can exceed the limit, so show it as it is.
  const used =
    monthlyRemaining > 0 ? limit - monthlyRemaining : Math.round(balance.used)
  return { limit, used, monthlyRemaining, topUpRemaining, remaining }
}
