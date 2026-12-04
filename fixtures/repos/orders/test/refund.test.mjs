import assert from "node:assert/strict";
import { test } from "node:test";
import { partialRefund } from "../src/refund.mjs";

test("partial refund sums the returned lines", () => {
  const r = partialRefund({ id: "o", status: "paid", refunds: [] }, [{ price: 100, qty: 2 }]);
  assert.equal(r.amount, 200);
});
