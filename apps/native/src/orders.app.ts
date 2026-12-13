import { createApp } from "../../../src";
import { health, accessLog } from "../../../src/ops";
import { ordersRoutes, type Identify } from "./features/orders/orders.routes";
import type { createOrders } from "./features/orders/orders.service";

export function buildOrdersApp(
  orders: ReturnType<typeof createOrders>,
  identify: Identify,
  ready: () => boolean,
) {
  return createApp({ strictRoutes: true })
    .use(accessLog())
    .use(health(ready))
    .use(ordersRoutes(orders, identify));
}
