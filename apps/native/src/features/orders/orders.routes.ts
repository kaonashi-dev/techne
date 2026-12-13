import { createApp, problem, status, t } from "../../../../../src";
import { OrderConflict, type createOrders } from "./orders.service";

export type Identify = (token: string) => { canOrder: boolean } | undefined;

export function ordersRoutes(orders: ReturnType<typeof createOrders>, identify: Identify) {
  const item = t.Object({ id: t.String(), amount: t.Integer() });
  return createApp({ prefix: "/orders" })
    .derive(({ headers }) => ({ actor: identify(headers.authorization ?? "") }))
    .beforeHandle(({ actor }) => {
      if (!actor) return problem(401);
      if (!actor.canOrder) return problem(403);
    })
    .error(OrderConflict, () => problem(409, { detail: "Key already used for another amount" }))
    .post(
      "/",
      {
        id: "orders.place",
        headers: t.Object({ "idempotency-key": t.String({ pattern: "\\S" }) }),
        body: t.Object({ amount: t.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }) }),
        response: { 201: item },
      },
      ({ headers, body }) =>
        status(201, orders.place({ id: headers["idempotency-key"], amount: body.amount })),
    )
    .get(
      "/",
      {
        id: "orders.list",
        query: t.Object({
          after: t.Optional(t.String()),
          limit: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
        }),
        response: t.Array(item),
      },
      ({ query }) => orders.list(query.after ?? "", query.limit ?? 20),
    );
}
