import {
  allocation,
  cashflow,
  expenseValue,
  money as formatMoney,
  obligations,
  settings,
  shift,
  summary,
  toBase,
  today,
  type Ledger,
} from "./model.js";

// Núcleo determinista del asesor: todas las cifras que ve el usuario se
// calculan acá. El modelo de lenguaje solo conversa y decide qué herramienta usar.

export type Need = { label: string; amount: number; categoryId?: string };
export type PlanCut = {
  categoryId: string;
  name: string;
  from: number;
  to: number;
  spent: number;
  essential: boolean;
  consequence: string;
};
export type PlanRaise = {
  categoryId: string;
  name: string;
  from: number;
  to: number;
};
export type Scenario = {
  id: "conservative" | "balanced" | "intensive";
  label: string;
  description: string;
  cuts: PlanCut[];
  raises: PlanRaise[];
  fromUnassigned: number;
  freed: number;
  need: number;
  shortfall: number;
  leftover: number;
};
export type Plan = {
  month: string;
  needs: Need[];
  excluded: string[];
  budget: number;
  unassigned: number;
  daysLeft: number;
  scenarios: Scenario[];
};

const essentialName =
  /comida|aliment|almuerzo|cena|desayuno|super|farmacia|medic|salud|pa[ñn]al|transporte|electric|luz|gas|agua|internet|celular|alquiler|limpieza|higiene|escuela|colegio/i;

const discretionaryName =
  /extra|snack|golosin|delivery|pedidos|salida|ocio|entreten|regalo|ropa|indument|compras|suscrip|streaming|hobby|vicio|cafe|caf[eé]/i;

const flat = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[  ]/g, " ");

// Interpreta importes argentinos: 150k, 150 mil, 1,5 millones, 3 lucas,
// $250.000, 50,000, 250000. Devuelve centavos.
export function parseAmounts(input: string, bare = true): number[] {
  let rest = " " + flat(input) + " ";
  const found: number[] = [];
  const take = (pattern: RegExp, convert: (m: RegExpExecArray) => number) => {
    rest = rest.replace(pattern, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpExecArray;
      const value = convert(m);
      if (Number.isFinite(value) && value > 0)
        found.push(Math.round(value * 100));
      return " ";
    });
  };
  const decimal = (s: string) => Number(s.replace(",", "."));
  take(/(\d+(?:[.,]\d+)?)\s*(millones|millon|palos?|mil|k|lucas?)\b/g, (m) => {
    const unit = m[2];
    const factor = /^(millon|palo)/.test(unit) ? 1_000_000 : 1_000;
    const raw = m[1];
    const n = /^\d{1,3}(?:\.\d{3})+$/.test(raw)
      ? Number(raw.replace(/\./g, ""))
      : decimal(raw);
    return n * factor;
  });
  take(/\$?\s*(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?(?!\d)/g, (m) =>
    Number(m[1].replace(/\./g, "") + (m[2] ? "." + m[2] : "")),
  );
  take(/\$?\s*(\d{1,3}(?:,\d{3})+)(?!\d)/g, (m) =>
    Number(m[1].replace(/,/g, "")),
  );
  take(/\$\s*(\d+(?:,\d{1,2})?)/g, (m) => decimal(m[1]));
  if (bare) take(/\b(\d{4,9})\b/g, (m) => Number(m[1]));
  return found;
}

// Calculadora segura (sin eval) para que el modelo no haga cuentas de cabeza.
export function calculate(expression: string): number | null {
  const source = expression.replace(/\s+/g, "").replace(/,/g, ".");
  if (!source || source.length > 120 || !/^[\d+\-*/().]+$/.test(source))
    return null;
  let pos = 0;
  const peek = () => source[pos];
  const number = (): number => {
    if (peek() === "(") {
      pos++;
      const value = sum();
      if (peek() !== ")") throw new Error("paréntesis");
      pos++;
      return value;
    }
    if (peek() === "-") {
      pos++;
      return -number();
    }
    const start = pos;
    while (pos < source.length && /[\d.]/.test(source[pos])) pos++;
    const value = Number(source.slice(start, pos));
    if (pos === start || !Number.isFinite(value)) throw new Error("número");
    return value;
  };
  const product = (): number => {
    let value = number();
    while (peek() === "*" || peek() === "/") {
      const op = source[pos++];
      const right = number();
      if (op === "/" && right === 0) throw new Error("división");
      value = op === "*" ? value * right : value / right;
    }
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (peek() === "+" || peek() === "-") {
      const op = source[pos++];
      const right = product();
      value = op === "+" ? value + right : value - right;
    }
    return value;
  };
  try {
    const value = sum();
    return pos === source.length && Number.isFinite(value)
      ? Math.round(value * 100) / 100
      : null;
  } catch {
    return null;
  }
}

function monthRows(data: Ledger, month: string, date: string) {
  const base = data.baseCurrency ?? "ARS";
  const info = summary(data, month, date);
  const pending = obligations(data, month).filter((r) => !r.paid);
  const rows = data.categories
    .filter((c) => !c.archived)
    .map((c) => {
      const budget = toBase(
        data,
        allocation(data, c, month),
        c.currency,
        month,
      );
      const spent = info.categorySpent[c.id] ?? 0;
      const due = pending
        .filter((r) => r.category === c.id)
        .reduce((sum, r) => sum + r.remaining, 0);
      return {
        category: c,
        budget,
        spent,
        due,
        remaining: budget - spent,
        // Solo se tocan categorías en moneda base para no mezclar conversiones.
        editable: c.currency === base,
      };
    });
  const assigned = rows.reduce((sum, r) => sum + r.budget, 0);
  return { info, rows, assigned, base, pending };
}

export function previousAverage(
  data: Ledger,
  categoryId: string,
  month: string,
) {
  const totals = [1, 2, 3].map((back) => {
    const m = shift(month, -back);
    return data.expenses
      .filter((e) => e.category === categoryId && e.date.startsWith(m))
      .reduce((sum, e) => sum + expenseValue(data, e), 0);
  });
  const used = totals.filter((t) => t > 0);
  return used.length
    ? Math.round(used.reduce((a, b) => a + b, 0) / used.length)
    : 0;
}

// Foto del mes para el modelo. Los importes van ya formateados.
export function overview(data: Ledger, date = today()) {
  const month = date.slice(0, 7);
  const { info, rows, assigned, pending } = monthRows(data, month, date);
  const fmt = (v: number) => formatMoney(v, data.baseCurrency);
  const cash = cashflow(data, month);
  return {
    hoy: date,
    mes: month,
    moneda: data.baseCurrency ?? "ARS",
    diasRestantes: info.left,
    presupuestoMensual: fmt(info.budget),
    asignadoACategorias: fmt(assigned),
    sinAsignar: fmt(info.budget - assigned),
    gastado: fmt(info.spent),
    topeRestante: fmt(info.remaining),
    pagosPendientes: fmt(info.pending),
    libreTrasPendientes: fmt(info.free),
    porDiaSugerido: fmt(info.daily),
    ...(cash.active
      ? {
          ingresosCobradosEsteMes: fmt(cash.received),
          saldoEnMano: fmt(cash.inHand),
        }
      : {}),
    categorias: rows.map((r) => ({
      id: r.category.id,
      nombre: r.category.name,
      grupo: r.category.group || undefined,
      tipo:
        r.category.kind === "fixed"
          ? "fijo"
          : r.category.kind === "reserve"
            ? "reserva"
            : "variable",
      moneda: r.category.currency,
      asignado: fmt(r.budget),
      gastado: fmt(r.spent),
      restante: fmt(r.remaining),
      pagoPendiente: r.due ? fmt(r.due) : undefined,
      promedioUltimos3Meses: fmt(previousAverage(data, r.category.id, month)),
      porcentajeUsado: r.budget
        ? Math.round((r.spent / r.budget) * 100)
        : undefined,
      editableEnPlanes: r.editable && r.category.kind === "variable",
    })),
    obligacionesPendientes: pending.map((r) => ({
      nombre: r.name,
      vence: r.due,
      importe: fmt(r.remaining),
    })),
  };
}

export function categoryHistory(
  data: Ledger,
  categoryId: string,
  date = today(),
) {
  const category = data.categories.find((c) => c.id === categoryId);
  if (!category) return { error: "Categoría inexistente." };
  const month = date.slice(0, 7);
  const fmt = (v: number) => formatMoney(v, data.baseCurrency);
  const months = [5, 4, 3, 2, 1, 0].map((back) => {
    const m = shift(month, -back);
    const spent = data.expenses
      .filter((e) => e.category === categoryId && e.date.startsWith(m))
      .reduce((sum, e) => sum + expenseValue(data, e), 0);
    return { mes: m, gastado: fmt(spent), _raw: spent };
  });
  const merchants = new Map<string, number>();
  for (const e of data.expenses)
    if (e.category === categoryId && e.date >= shift(month, -2) + "-01") {
      const key = e.merchant || e.description || "Sin detalle";
      merchants.set(key, (merchants.get(key) ?? 0) + expenseValue(data, e));
    }
  return {
    categoria: category.name,
    meses: months.map(({ _raw, ...m }) => m),
    comerciosFrecuentes: [...merchants.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([nombre, total]) => ({ nombre, total: fmt(total) })),
  };
}

export function searchExpenses(
  data: Ledger,
  query: { from: string; to: string; keyword?: string; categoryId?: string },
) {
  const fmt = (v: number) => formatMoney(v, data.baseCurrency);
  const keyword = flat(query.keyword ?? "");
  const matches = data.expenses
    .filter(
      (e) =>
        e.date >= query.from &&
        e.date <= query.to &&
        (!query.categoryId || e.category === query.categoryId) &&
        (!keyword || flat(e.merchant + " " + e.description).includes(keyword)),
    )
    .sort((a, b) => b.date.localeCompare(a.date));
  return {
    cantidad: matches.length,
    total: fmt(matches.reduce((sum, e) => sum + expenseValue(data, e), 0)),
    ultimos: matches.slice(0, 10).map((e) => ({
      fecha: e.date,
      detalle: e.merchant || e.description,
      importe: fmt(expenseValue(data, e)),
      categoria: data.categories.find((c) => c.id === e.category)?.name,
    })),
  };
}

export function evaluatePurchase(data: Ledger, amount: number, date = today()) {
  const month = date.slice(0, 7);
  const { info, assigned } = monthRows(data, month, date);
  const fmt = (v: number) => formatMoney(v, data.baseCurrency);
  const cash = cashflow(data, month);
  const unassigned = info.budget - assigned;
  const days = Math.max(1, info.left);
  const freeAfter = info.free - amount;
  const verdict =
    freeAfter >= 0 && (!cash.active || cash.inHand - amount >= 0)
      ? unassigned >= amount
        ? "Entra en el presupuesto sin asignar, sin tocar categorías."
        : "Entra en lo que queda libre, pero reduce el margen diario."
      : "No entra sin recortar categorías o postergarla.";
  return {
    compra: fmt(amount),
    veredicto: verdict,
    sinAsignarAntes: fmt(unassigned),
    sinAsignarDespues: fmt(unassigned - amount),
    topeRestanteDespues: fmt(info.remaining - amount),
    libreTrasPendientesDespues: fmt(freeAfter),
    porDiaAntes: fmt(Math.max(0, Math.floor(info.free / days))),
    porDiaDespues: fmt(Math.max(0, Math.floor(freeAfter / days))),
    ...(cash.active
      ? {
          saldoEnManoDespues: fmt(cash.inHand - amount),
        }
      : {}),
    diasRestantes: info.left,
  };
}

const roundPeso = (cents: number) => Math.floor(cents / 100) * 100;

function spread(caps: { id: string; cap: number }[], amount: number) {
  const out = new Map<string, number>();
  const total = caps.reduce((sum, c) => sum + c.cap, 0);
  if (!total || amount <= 0) return out;
  const goal = Math.min(amount, total);
  let given = 0;
  for (const c of caps) {
    const part = Math.min(c.cap, roundPeso(Math.floor((goal * c.cap) / total)));
    out.set(c.id, part);
    given += part;
  }
  for (const c of [...caps].sort((a, b) => b.cap - a.cap)) {
    if (given >= goal) break;
    const room = c.cap - (out.get(c.id) ?? 0);
    const add = Math.min(room, goal - given);
    if (add > 0) {
      out.set(c.id, (out.get(c.id) ?? 0) + add);
      given += add;
    }
  }
  return out;
}

function concentrate(caps: { id: string; cap: number }[], amount: number) {
  const out = new Map<string, number>();
  let left = amount;
  for (const c of [...caps].sort((a, b) => b.cap - a.cap)) {
    if (left <= 0) break;
    const part = Math.min(c.cap, left);
    if (part > 0) {
      out.set(c.id, part);
      left -= part;
    }
  }
  return out;
}

// Propone cómo cubrir necesidades extra: primero con presupuesto sin asignar y
// luego recortando categorías variables no esenciales. Nunca toca gastos fijos,
// reservas ni lo ya gastado.
export function planReallocation(
  data: Ledger,
  needsInput: Need[],
  excluded: string[] = [],
  date = today(),
): Plan {
  const month = date.slice(0, 7);
  const { info, rows, assigned } = monthRows(data, month, date);
  const needs = needsInput
    .filter((n) => Number.isSafeInteger(n.amount) && n.amount > 0)
    .slice(0, 8);
  const need = needs.reduce((sum, n) => sum + n.amount, 0);
  const unassigned = Math.max(0, info.budget - assigned);
  const raiseIds = new Set(
    needs
      .map((n) => n.categoryId)
      .filter(
        (id): id is string =>
          !!id && rows.some((r) => r.category.id === id && r.editable),
      ),
  );
  const candidates = rows
    .filter(
      (r) =>
        r.editable &&
        r.category.kind === "variable" &&
        !excluded.includes(r.category.id) &&
        !raiseIds.has(r.category.id),
    )
    .map((r) => ({
      row: r,
      essential:
        !discretionaryName.test(r.category.name) &&
        (essentialName.test(r.category.name) ||
          essentialName.test(r.category.group)),
      capacity: Math.max(0, r.budget - r.spent - r.due),
    }))
    .filter((c) => c.capacity >= 100);
  const days = Math.max(1, info.left);
  const toCut = Math.max(0, need - unassigned);
  const definitions = [
    {
      id: "conservative" as const,
      label: "Conservador",
      description:
        "Recorta pocas categorías no esenciales, hasta el 30% de lo que les queda. No toca gastos esenciales.",
      share: 0.3,
      essentialShare: 0,
      mode: "concentrate" as const,
    },
    {
      id: "balanced" as const,
      label: "Equilibrado",
      description:
        "Reparte el ajuste entre varias categorías y solo roza un poco las esenciales si hace falta.",
      share: 0.5,
      essentialShare: 0.1,
      mode: "spread" as const,
    },
    {
      id: "intensive" as const,
      label: "Ajuste intensivo",
      description:
        "Recorta con más fuerza las no esenciales y hasta un cuarto de las esenciales.",
      share: 1,
      essentialShare: 0.25,
      mode: "spread" as const,
    },
  ];
  const scenarios: Scenario[] = [];
  for (const def of definitions) {
    const tier = (essential: boolean, share: number) =>
      candidates
        .filter((c) => c.essential === essential)
        .map((c) => ({
          id: c.row.category.id,
          cap: roundPeso(c.capacity * share),
        }))
        .filter((c) => c.cap > 0);
    const first = tier(false, def.share);
    const cutMap = new Map<string, number>(
      (def.mode === "concentrate" ? concentrate : spread)(first, toCut),
    );
    const done = [...cutMap.values()].reduce((a, b) => a + b, 0);
    if (done < toCut && def.essentialShare > 0)
      for (const [id, amount] of spread(
        tier(true, def.essentialShare),
        toCut - done,
      ))
        cutMap.set(id, (cutMap.get(id) ?? 0) + amount);
    const cuts: PlanCut[] = [...cutMap.entries()]
      .filter(([, amount]) => amount > 0)
      .map(([id, amount]) => {
        const c = candidates.find((x) => x.row.category.id === id)!;
        const left = c.row.budget - amount - c.row.spent;
        return {
          categoryId: id,
          name: c.row.category.name,
          from: c.row.budget,
          to: c.row.budget - amount,
          spent: c.row.spent,
          essential: c.essential,
          consequence: `Te quedarían ${formatMoney(left, data.baseCurrency)} para el resto del mes (${formatMoney(Math.max(0, Math.floor(left / days)), data.baseCurrency)} por día).`,
        };
      })
      .sort((a, b) => b.from - b.to - (a.from - a.to));
    const cutTotal = cuts.reduce((sum, c) => sum + (c.from - c.to), 0);
    const fromUnassigned = Math.min(unassigned, need);
    const shortfall = Math.max(0, need - fromUnassigned - cutTotal);
    const raises: PlanRaise[] = needs
      .filter((n) => n.categoryId && raiseIds.has(n.categoryId))
      .map((n) => {
        const r = rows.find((x) => x.category.id === n.categoryId)!;
        return {
          categoryId: r.category.id,
          name: r.category.name,
          from: r.budget,
          to: r.budget + n.amount,
        };
      });
    scenarios.push({
      id: def.id,
      label: def.label,
      description: def.description,
      cuts,
      raises,
      fromUnassigned,
      freed: fromUnassigned + cutTotal,
      need,
      shortfall,
      leftover: unassigned - fromUnassigned,
    });
  }
  // Escenarios que resultan idénticos no aportan una alternativa real.
  const distinct = scenarios.filter(
    (s, i) =>
      i === 0 ||
      !scenarios
        .slice(0, i)
        .some(
          (p) =>
            JSON.stringify(p.cuts.map((c) => [c.categoryId, c.to])) ===
            JSON.stringify(s.cuts.map((c) => [c.categoryId, c.to])),
        ),
  );
  return {
    month,
    needs,
    excluded,
    budget: info.budget,
    unassigned,
    daysLeft: info.left,
    scenarios: need ? distinct : [],
  };
}

export type Override = { categoryId: string; to: number };

// Aplica un escenario (opcionalmente editado) al mes. Valida todo de nuevo con
// los datos actuales: nada confía en lo que muestra el cliente.
export function applyPlan(
  data: Ledger,
  plan: Plan,
  scenarioId: string,
  overrides: Override[] = [],
  date = today(),
): Ledger {
  const month = date.slice(0, 7);
  if (plan.month !== month)
    throw new Error("La propuesta es de otro mes. Pedime una nueva.");
  const scenario = plan.scenarios.find((s) => s.id === scenarioId);
  if (!scenario) throw new Error("Esa alternativa no existe.");
  const { info, rows, assigned } = monthRows(data, month, date);
  const targets = new Map<string, { from: number; to: number }>();
  for (const c of scenario.cuts)
    targets.set(c.categoryId, { from: c.from, to: c.to });
  for (const r of scenario.raises)
    targets.set(r.categoryId, { from: r.from, to: r.to });
  for (const o of overrides) {
    const target = targets.get(o.categoryId);
    if (!target)
      throw new Error("Solo podés editar las categorías de la propuesta.");
    if (!Number.isSafeInteger(o.to) || o.to < 0)
      throw new Error("Revisá los importes editados.");
    target.to = o.to;
  }
  let next = settings(data, month).allocations;
  let total = assigned;
  for (const [id, target] of targets) {
    const row = rows.find((r) => r.category.id === id);
    if (!row || !row.editable)
      throw new Error("Una categoría de la propuesta ya no está disponible.");
    if (row.budget !== target.from)
      throw new Error(
        "Tus montos cambiaron desde la propuesta. Pedime una nueva.",
      );
    if (target.to < row.spent + row.due && target.to < target.from)
      throw new Error(
        `En ${row.category.name} ya gastaste o debés más que ese monto.`,
      );
    next = { ...next, [id]: target.to };
    total += target.to - target.from;
  }
  if (total > Math.max(assigned, info.budget))
    throw new Error("Esa edición asigna más que tu presupuesto mensual.");
  return {
    ...data,
    months: {
      ...data.months,
      [month]: { ...settings(data, month), allocations: next },
    },
  };
}

// Importes que aparecen en un texto, en centavos (para verificar cifras).
export function figuresIn(text: string): number[] {
  return parseAmounts(text, false).filter((v) => v >= 100_000);
}
