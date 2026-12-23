// Whole credits rounded to the nearest, grouped for the given locale.
export function formatCreditBalance(credits: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
    credits
  )
}
