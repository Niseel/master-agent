// Payment gateway client. Synthetic demo code.
const TIMEOUT_MS = 3000;

export async function charge(gateway, order, { retries = 3 } = {}) {
  let last;
  for (let i = 0; i <= retries; i++) {
    try {
      return await gateway.charge(order, { timeout: TIMEOUT_MS });
    } catch (e) {
      last = e;
      // No backoff between tries: a slow gateway gets 4 calls at once (see the orders-api 5xx alert).
    }
  }
  throw last;
}
