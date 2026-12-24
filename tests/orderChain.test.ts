import { expect, test } from "bun:test";
import { orderLegs, type OrderMark, type UnitOrders } from "../src/orderChain";

const mark = (x: number, z: number, entityId?: string): OrderMark => ({ x, z, color: 1, entityId });
const unit = (x: number, current: OrderMark | undefined, queued: OrderMark[] = [], travelling = true): UnitOrders =>
  ({ x, z: 0, current, travelling, queued });
const ends = (units: UnitOrders[]) => orderLegs(units).map(({ from, to }) => [from.x, to.x]);

test("units with the same orders share every leg, the first one from their middle", () => {
  const orders = () => [mark(10, 0), mark(20, 0)];
  expect(ends([unit(0, mark(5, 0), orders()), unit(2, mark(5, 0), orders())])).toEqual([[1, 5], [5, 10], [10, 20]]);
});

test("units that come from different places and go on together share only what they share", () => {
  expect(ends([unit(0, mark(5, 0), [mark(20, 0)]), unit(40, mark(35, 0), [mark(20, 0)])]))
    .toEqual([[0, 5], [40, 35], [5, 20], [35, 20]]);
});

test("a unit at work on its current order has no leg to it, only on from it", () => {
  expect(ends([unit(4, mark(5, 0, "ore"), [mark(20, 0)], false)])).toEqual([[5, 20]]);
});
