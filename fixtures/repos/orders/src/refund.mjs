// Refunds for paid orders. Synthetic demo code.
export const MAX_PARTIAL_REFUNDS = 2;

/** Refund part of an order: the returned lines only. */
export function partialRefund(order, lines) {
  if (order.status !== "paid") throw new Error("Order is not paid");
  if ((order.refunds ?? []).length >= MAX_PARTIAL_REFUNDS) throw new Error("Too many partial refunds");
  const amount = lines.reduce((sum, l) => sum + l.price * l.qty, 0);
  // TODO(#1234): amounts from 2,000,000 need the accountant's approval (AC 2) — not done yet.
  return { orderId: order.id, amount, approved: true };
}

export function fullRefund(order) {
  if (order.status !== "paid") throw new Error("Order is not paid");
  return { orderId: order.id, amount: order.total, approved: true };
}
