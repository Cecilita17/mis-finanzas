import test from "node:test";
import assert from "node:assert/strict";
import {
  applyPlan,
  calculate,
  evaluatePurchase,
  figuresIn,
  overview,
  parseAmounts,
  planReallocation,
} from "./advisor";
import { allocation, initial, summary, toBase, today, type Expense, type Ledger } from "./model";

const date = "2026-12-10";
const month = date.slice(0, 7);
const expense = (category: string, amount: number): Expense => ({
  id: category + amount,
  amount,
  currency: "ARS",
  rate: 100,
  category,
  date: month + "-03",
  description: "",
  merchant: "Comercio",
  method: "Efectivo",
});
function ledger(): Ledger {
  return {
    ...initial,
    months: { [month]: { budget: initial.budget, rate: initial.rate, allocations: {} } },
    expenses: [
      expense("1", 60_000_00),
      expense("2", 200_000_00),
      expense("4", 20_000_00),
      expense("10", 50_000_00),
    ],
  };
}

test("interpreta importes argentinos", () => {
  assert.deepEqual(parseAmounts("150k"), [15_000_000]);
  assert.deepEqual(parseAmounts("150 mil"), [15_000_000]);
  assert.deepEqual(parseAmounts("1,5 millones"), [150_000_000]);
  assert.deepEqual(parseAmounts("3 lucas"), [300_000]);
  assert.deepEqual(parseAmounts("$250.000"), [25_000_000]);
  assert.deepEqual(parseAmounts("agregá 50,000"), [5_000_000]);
  assert.deepEqual(parseAmounts("una compra de 150k y 100k extra"), [15_000_000, 10_000_000]);
  assert.deepEqual(figuresIn("en diciembre de 2026"), []);
  assert.deepEqual(figuresIn("quedan $1.498.760"), [149_876_000]);
});

test("la calculadora es exacta y rechaza expresiones peligrosas", () => {
  assert.equal(calculate("150000 + 100000"), 250000);
  assert.equal(calculate("(1650000 - 1600000) * 2 / 4"), 25000);
  assert.equal(calculate("process.exit()"), null);
  assert.equal(calculate("1/0"), null);
});

test("el plan cubre la necesidad sin tocar fijos, reservas ni lo gastado", () => {
  const data = ledger();
  const plan = planReallocation(data, [{ label: "compra", amount: 150_000_00 }, { label: "marido", amount: 100_000_00 }], [], date);
  assert.ok(plan.scenarios.length >= 1);
  const info = summary(data, month, date);
  const assigned = data.categories.reduce((s, c) => s + toBase(data, allocation(data, c, month), c.currency, month), 0);
  const unassigned = Math.max(0, info.budget - assigned);
  for (const scenario of plan.scenarios) {
    const cut = scenario.cuts.reduce((s, c) => s + (c.from - c.to), 0);
    assert.equal(scenario.fromUnassigned + cut + scenario.shortfall, 250_000_00);
    assert.equal(scenario.fromUnassigned, Math.min(unassigned, 250_000_00));
    for (const c of scenario.cuts) {
      const category = data.categories.find((x) => x.id === c.categoryId)!;
      assert.equal(category.kind, "variable");
      assert.ok(c.to >= c.spent, "no baja de lo ya gastado");
      assert.ok(c.to < c.from);
    }
  }
  assert.ok(plan.scenarios.some((s) => s.shortfall === 0));
});

test("respeta categorías excluidas y protege esenciales en el conservador", () => {
  const data = ledger();
  const plan = planReallocation(data, [{ label: "x", amount: 200_000_00 }], ["2"], date);
  for (const s of plan.scenarios) assert.ok(!s.cuts.some((c) => c.categoryId === "2"));
  const conservative = plan.scenarios.find((s) => s.id === "conservative")!;
  assert.ok(conservative.cuts.every((c) => !c.essential));
});

test("aplicar un escenario requiere datos vigentes y respeta ediciones", () => {
  const data = ledger();
  const plan = planReallocation(data, [{ label: "x", amount: 300_000_00 }], [], date);
  const scenario = plan.scenarios[0];
  const next = applyPlan(data, plan, scenario.id, [], date);
  for (const c of scenario.cuts)
    assert.equal(allocation(next, data.categories.find((x) => x.id === c.categoryId)!, month), c.to);
  assert.equal(allocation(data, data.categories[0], month), data.categories[0].amount, "no muta el original");
  const cut = scenario.cuts[0];
  assert.throws(() => applyPlan(data, plan, scenario.id, [{ categoryId: "99", to: 1 }], date));
  assert.throws(() => applyPlan(data, plan, scenario.id, [{ categoryId: cut.categoryId, to: -5 }], date));
  const changed = applyPlan(data, plan, scenario.id, [], date);
  assert.throws(() => applyPlan(changed, plan, scenario.id, [], date), /cambiaron/);
  assert.throws(() => applyPlan(data, plan, scenario.id, [], "2027-01-05"), /otro mes/);
});

test("resumen y evaluación de compra usan datos reales", () => {
  const data = ledger();
  const view = overview(data, date);
  assert.equal(view.categorias.length, 13);
  assert.match(view.sinAsignar, /\d/);
  const purchase = evaluatePurchase(data, 150_000_00, date);
  assert.match(purchase.veredicto, /./);
  assert.notEqual(purchase.porDiaAntes, purchase.porDiaDespues);
  assert.equal(today().length, 10);
});
