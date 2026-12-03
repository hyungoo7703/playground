// A ledger entry can be priced "at the going rate" (싯가) while its amount is not known yet.
// The sheet keeps that word in the amount cell; in the app such an entry has amount 0 and
// isMarketPrice true (see SHAPES in api.js), so sums stay sums.
export const MARKET_PRICE = "싯가";

// What one entry costs, as text
export const amountLabel = (item) => (item.isMarketPrice ? MARKET_PRICE : `${item.amount.toLocaleString()}원`);

// What several entries come to: "12,000원", "12,000원 + 싯가" when some are not priced yet, or just "싯가"
export function sumLabel(items) {
  const total = items.reduce((sum, item) => sum + item.amount, 0);
  if (!items.some((item) => item.isMarketPrice)) return `${total.toLocaleString()}원`;
  return total > 0 ? `${total.toLocaleString()}원 + ${MARKET_PRICE}` : MARKET_PRICE;
}
