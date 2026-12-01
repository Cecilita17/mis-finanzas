import { useState } from "react";
import { Check, Pencil, Repeat, X } from "lucide-react";
import type { Scenario } from "./advisor";
import { amountInput, cents, money, type Ledger, type Proposal } from "./model";

type Props = {
  proposal: Proposal;
  data: Ledger;
  busy: boolean;
  apply: (scenario: string, overrides: { categoryId: string; to: number }[]) => void;
  another: () => void;
  discard: () => void;
};

function Bar({ from, to, spent }: { from: number; to: number; spent: number }) {
  const pct = (value: number) =>
    from > 0 ? Math.max(0, Math.min(100, (value / from) * 100)) : 0;
  return (
    <div className="plan-bar" aria-hidden="true">
      <span className="plan-before" />
      <span className="plan-after" style={{ width: pct(to) + "%" }} />
      <span className="plan-spent" style={{ width: pct(Math.min(spent, to)) + "%" }} />
    </div>
  );
}

export default function PlanCard({ proposal, data, busy, apply, another, discard }: Props) {
  const plan = proposal.plan!;
  const [index, setIndex] = useState(0);
  const [editing, setEditing] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const currency = data.baseCurrency ?? "ARS";
  const fmt = (value: number) => money(value, currency);
  const applied = proposal.applied;
  const shown: Scenario =
    plan.scenarios.find((s) => s.id === applied?.scenario) ??
    plan.scenarios[Math.min(index, plan.scenarios.length - 1)];
  const rows: {
    categoryId: string;
    name: string;
    from: number;
    to: number;
    spent: number;
    consequence: string;
  }[] = [
    ...shown.cuts,
    ...shown.raises.map((r) => ({ ...r, spent: 0, consequence: "" })),
  ];
  const value = (id: string, fallback: number) => {
    if (applied) return applied.overrides.find((o) => o.categoryId === id)?.to ?? fallback;
    const raw = edits[id];
    if (raw === undefined) return fallback;
    const parsed = cents(raw);
    return Number.isSafeInteger(parsed) ? parsed : NaN;
  };
  const overrides = rows
    .map((r) => ({ categoryId: r.categoryId, to: value(r.categoryId, r.to) }))
    .filter((o, i) => edits[rows[i].categoryId] !== undefined && o.to !== rows[i].to);
  const invalid = overrides.some((o) => !Number.isSafeInteger(o.to));
  const cutTotal = shown.cuts.reduce(
    (sum, c) => sum + (c.from - value(c.categoryId, c.to)),
    0,
  );
  return (
    <div className="proposal plan-card">
      <h3>{applied ? "Reorganización aplicada" : "Reorganizar el presupuesto"}</h3>
      <div className="plan-needs">
        {plan.needs.map((n, i) => (
          <span className="plan-chip" key={i}>
            {n.label} <b>{fmt(n.amount)}</b>
          </span>
        ))}
      </div>
      {plan.scenarios.length > 1 && !applied && (
        <div className="plan-tabs" role="tablist">
          {plan.scenarios.map((s, i) => (
            <button
              key={s.id}
              role="tab"
              aria-selected={i === index}
              className={i === index ? "active" : ""}
              disabled={busy}
              onClick={() => {
                setIndex(i);
                setEdits({});
                setEditing(false);
              }}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      <p className="plan-description">
        <b>{shown.label}.</b> {shown.description}
      </p>
      <div className="plan-stats">
        <div>
          <small>Necesitás</small>
          <b>{fmt(shown.need)}</b>
        </div>
        <div>
          <small>De lo sin asignar</small>
          <b>{fmt(shown.fromUnassigned)}</b>
        </div>
        <div>
          <small>Recortes</small>
          <b>{fmt(cutTotal)}</b>
        </div>
      </div>
      {shown.shortfall > 0 && (
        <p className="error">
          Con este escenario faltan {fmt(shown.shortfall)}. Probá otra alternativa,
          reducí el monto o repartilo en más de un mes.
        </p>
      )}
      {rows.length === 0 && shown.shortfall === 0 && (
        <p className="muted">
          Alcanza con tu presupuesto sin asignar: no hace falta tocar ninguna categoría.
        </p>
      )}
      {rows.map((row) => {
        const raised = row.to > row.from;
        const next = value(row.categoryId, row.to);
        const diff = Number.isFinite(next) ? next - row.from : 0;
        const consequence = row.consequence;
        return (
          <div className="plan-row" key={row.categoryId}>
            <div className="plan-row-head">
              <strong>{row.name}</strong>
              <b className={diff < 0 ? "minus" : "plus"}>
                {diff > 0 ? "+" : ""}
                {fmt(diff)}
              </b>
            </div>
            <div className="plan-row-sub">
              <span>{fmt(row.from)}</span>
              <span aria-hidden="true">→</span>
              {editing && !applied ? (
                <input
                  aria-label={"Nuevo monto de " + row.name}
                  inputMode="decimal"
                  value={edits[row.categoryId] ?? amountInput(row.to)}
                  onChange={(e) =>
                    setEdits((v) => ({ ...v, [row.categoryId]: e.target.value }))
                  }
                />
              ) : (
                <b>{Number.isFinite(next) ? fmt(next) : "—"}</b>
              )}
            </div>
            {!raised && (
              <Bar
                from={row.from}
                to={Number.isFinite(next) ? next : row.to}
                spent={row.spent}
              />
            )}
            {consequence && !editing && <small>{consequence}</small>}
          </div>
        );
      })}
      <p className="proposal-total">
        Queda sin asignar <b>{fmt(shown.leftover)}</b>
      </p>
      {applied ? (
        <p className="status">Aplicada · {shown.label}</p>
      ) : proposal.status === "discarded" ? (
        <p className="status">Descartada</p>
      ) : (
        <div className="actions">
          <button
            className="primary"
            disabled={busy || invalid}
            onClick={() => apply(shown.id, overrides)}
          >
            <Check size={16} /> Aplicar propuesta
          </button>
          {rows.length > 0 && (
            <button className="secondary" disabled={busy} onClick={() => setEditing(!editing)}>
              <Pencil size={15} /> {editing ? "Listo" : "Editar"}
            </button>
          )}
          <button
            className="secondary"
            disabled={busy}
            onClick={() => {
              if (plan.scenarios.length > 1) {
                setIndex((index + 1) % plan.scenarios.length);
                setEdits({});
                setEditing(false);
              } else another();
            }}
          >
            <Repeat size={15} /> Ver otra alternativa
          </button>
          <button className="text-button" disabled={busy} onClick={discard}>
            <X size={16} /> Descartar
          </button>
        </div>
      )}
    </div>
  );
}
