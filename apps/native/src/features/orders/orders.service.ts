export interface Order {
  id: string;
  amount: number;
}
export interface OrderStore {
  save(order: Order): Order;
  list(after: string, limit: number): Order[];
  consume(deliver: (order: Order) => void): boolean;
  receipt(order: Order): void;
}

export class OrderConflict extends Error {}

export function createOrders(store: OrderStore) {
  return {
    place(order: Order) {
      if (!order.id.trim() || !Number.isSafeInteger(order.amount) || order.amount <= 0)
        throw new Error("Invalid order");
      const saved = store.save(order);
      if (saved.amount !== order.amount) throw new OrderConflict();
      return saved;
    },
    list: store.list,
    processNext: () => store.consume(store.receipt),
  };
}
