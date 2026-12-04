// Tiny demo web app for the bug playbook. Synthetic.
import { createServer } from "node:http";
import { partialRefund } from "./src/refund.mjs";

const order = { id: "o-1", status: "paid", total: 3_000_000, refunds: [] };

createServer((req, res) => {
  if (req.url === "/refund") {
    // Bug: the line price comes as a string from the form, so the amount is wrong ("1000000" * 1 works, + does not).
    const r = partialRefund(order, [{ price: "1000000", qty: 3 }]);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end(`<h1>Hoàn tiền</h1><p id="amount">${r.amount}</p>`);
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<h1>Orders demo</h1><a href="/refund">Hoàn tiền một phần</a>`);
}).listen(4310, "127.0.0.1", () => console.log("http://127.0.0.1:4310"));
