import { useState } from "react";
import {
  ArrowRight,
  Check,
  ChevronDown,
  Coins,
  Pencil,
  Tag,
  Wallet,
  X,
} from "lucide-react";
import type { Scenario } from "./advisor";
import { icons } from "./icons";
import { amountInput, cents, money, type Ledger, type Proposal } from "./model";

type Props = {
  proposal: Proposal;
  data: Ledger;
  busy: boolean;
  apply: (
    scenario: string,
    overrides: { categoryId: string; to: number }[],
  ) => void;
  another: () => void;
  discard: () => void;
};

type Row = {
  categoryId: string;
  name: string;
  from: number;
  to: number;
  spent: number;
  consequence: string;
};

export function Bars() {
  return (
    <svg className="fin-bars" viewBox="0 0 54 48" aria-hidden="true">
      <rect x="2" y="30" width="12" height="16" rx="3" />
      <rect x="20" y="20" width="12" height="26" rx="3" />
      <rect x="38" y="4" width="12" height="42" rx="3" />
    </svg>
  );
}

export default function PlanCard({
  proposal,
  data,
  busy,
  apply,
  another,
  discard,
}: Props) {
  const plan = proposal.plan!;
  const applied = proposal.applied;
  const discarded = proposal.status === "discarded";
  const [index, setIndex] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const currency = data.baseCurrency ?? "ARS";
  const fmt = (value: number) => money(value, currency);
  const shown: Scenario =
    plan.scenarios.find((s) => s.id === applied?.scenario) ??
    plan.scenarios[Math.min(index, plan.scenarios.length - 1)];
  const rows: Row[] = [
    ...shown.cuts,
    ...shown.raises.map((r) => ({ ...r, spent: 0, consequence: "" })),
  ];
  const target = (row: Row) => {
    if (applied)
      return (
        applied.overrides.find((o) => o.categoryId === row.categoryId)?.to ??
        row.to
      );
    const raw = edits[row.categoryId];
    if (raw === undefined) return row.to;
    const parsed = cents(raw);
    return Number.isSafeInteger(parsed) ? parsed : NaN;
  };
  const overrides = rows
    .filter((r) => edits[r.categoryId] !== undefined && target(r) !== r.to)
    .map((r) => ({ categoryId: r.categoryId, to: target(r) }));
  const invalid = overrides.some((o) => !Number.isSafeInteger(o.to));
  const iconOf = (id: string) => {
    const key = data.categories.find((c) => c.id === id)?.icon as
      | keyof typeof icons
      | undefined;
    return (key && icons[key]) || Tag;
  };
  // Cada barra es la parte del total liberado que aporta esa fila.
  const lines = [
    ...(shown.fromUnassigned > 0
      ? [
          {
            id: "free",
            name: "Presupuesto sin asignar",
            amount: shown.fromUnassigned,
            Icon: Wallet,
          },
        ]
      : []),
    ...shown.cuts.map((c) => ({
      id: c.categoryId,
      name: c.name,
      amount: c.from - c.to,
      Icon: iconOf(c.categoryId),
    })),
  ];
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  const cycle = () => {
    if (plan.scenarios.length > 1) {
      setIndex((index + 1) % plan.scenarios.length);
      setEdits({});
      setEditing(false);
    } else another();
  };
  const title = applied
    ? "Reorganización aplicada"
    : discarded
      ? "Propuesta descartada"
      : "Propuesta de ajuste";
  const subtitle = [
    plan.scenarios.length > 1
      ? `${shown.label} (${plan.scenarios.indexOf(shown) + 1}/${plan.scenarios.length})`
      : shown.label,
    ...plan.needs.map((n) => n.label),
  ].join(" · ");

  const head = (
    <div className="fin-head">
      <span className="fin-icon">
        <Coins size={28} strokeWidth={1.6} />
      </span>
      <div>
        <h3>{title}</h3>
        <p>{subtitle}</p>
      </div>
      {(applied || discarded) && (
        <button
          className="fin-toggle"
          aria-label={open ? "Ocultar detalle" : "Ver detalle"}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <ChevronDown size={20} className={open ? "up" : ""} />
        </button>
      )}
    </div>
  );

  if ((applied || discarded) && !open)
    return (
      <div className="fin-card compact">
        {head}
        <p className="fin-status">
          {applied ? (
            <>
              <Check size={15} /> Aplicada · {fmt(shown.freed)} liberados
            </>
          ) : (
            "Descartada"
          )}
        </p>
      </div>
    );

  return (
    <div className="fin-card">
      {head}
      <div className="fin-hero">
        <div>
          <small>
            {shown.shortfall > 0
              ? "Total que se puede liberar"
              : "Total a liberar"}
          </small>
          <strong>{fmt(shown.freed)}</strong>
        </div>
        <Bars />
      </div>
      {shown.shortfall > 0 && (
        <p className="fin-warning">
          Faltan {fmt(shown.shortfall)} para cubrir {fmt(shown.need)}. Probá
          otra alternativa o reducí el monto.
        </p>
      )}
      {!reviewing && lines.length === 0 && (
        <p className="fin-hint">No hace falta tocar ninguna categoría.</p>
      )}
      {!reviewing && (
        <div className="fin-rows">
          {lines.map((l) => (
            <div className="fin-row" key={l.id}>
              <span className="fin-tile">
                <l.Icon size={22} strokeWidth={1.6} />
              </span>
              <div className="fin-row-body">
                <div className="fin-row-top">
                  <span>{l.name}</span>
                  <b>−{fmt(l.amount)}</b>
                </div>
                <div className="fin-progress" aria-hidden="true">
                  <span
                    style={{
                      width: (total ? (l.amount / total) * 100 : 0) + "%",
                    }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {reviewing && (
        <div className="fin-review">
          {!applied && plan.scenarios.length > 1 && (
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
          <p className="fin-hint">{shown.description}</p>
          <div className="fin-stats">
            <div>
              <small>Necesitás</small>
              <b>{fmt(shown.need)}</b>
            </div>
            <div>
              <small>Sin asignar</small>
              <b>{fmt(shown.fromUnassigned)}</b>
            </div>
            <div>
              <small>Recortes</small>
              <b>{fmt(shown.freed - shown.fromUnassigned)}</b>
            </div>
          </div>
          {rows.map((row) => {
            const next = target(row);
            const diff = Number.isFinite(next) ? next - row.from : 0;
            const Icon = iconOf(row.categoryId);
            return (
              <div className="fin-row review" key={row.categoryId}>
                <span className="fin-tile">
                  <Icon size={22} strokeWidth={1.6} />
                </span>
                <div className="fin-row-body">
                  <div className="fin-row-top">
                    <span>{row.name}</span>
                    <b className={diff < 0 ? "minus" : "plus"}>
                      {diff > 0 ? "+" : diff < 0 ? "−" : ""}
                      {fmt(Math.abs(diff))}
                    </b>
                  </div>
                  <div className="fin-change">
                    <span>{fmt(row.from)}</span>
                    <ArrowRight size={14} />
                    {editing && !applied ? (
                      <input
                        aria-label={"Nuevo monto de " + row.name}
                        inputMode="decimal"
                        value={edits[row.categoryId] ?? amountInput(row.to)}
                        onChange={(e) =>
                          setEdits((v) => ({
                            ...v,
                            [row.categoryId]: e.target.value,
                          }))
                        }
                      />
                    ) : (
                      <b>{Number.isFinite(next) ? fmt(next) : "—"}</b>
                    )}
                  </div>
                  {row.consequence && !editing && (
                    <small>{row.consequence}</small>
                  )}
                </div>
              </div>
            );
          })}
          <p className="fin-leftover">
            Queda sin asignar <b>{fmt(shown.leftover)}</b>
          </p>
        </div>
      )}
      {!applied && !discarded && (
        <div className={"fin-actions" + (reviewing ? " review" : "")}>
          {!reviewing ? (
            <>
              <button
                className="fin-btn solid"
                disabled={busy}
                onClick={() => setReviewing(true)}
              >
                Revisar propuesta <ArrowRight size={20} />
              </button>
              <button className="fin-btn ghost" disabled={busy} onClick={cycle}>
                Ver otra opción
              </button>
            </>
          ) : (
            <>
              <button
                className="fin-btn solid"
                disabled={busy || invalid}
                onClick={() => apply(shown.id, overrides)}
              >
                <Check size={18} /> Aplicar propuesta
              </button>
              {rows.length > 0 && (
                <button
                  className="fin-btn ghost"
                  disabled={busy}
                  onClick={() => setEditing(!editing)}
                >
                  <Pencil size={16} /> {editing ? "Listo" : "Editar"}
                </button>
              )}
              <button
                className="fin-btn ghost"
                disabled={busy}
                onClick={() => setReviewing(false)}
              >
                Volver
              </button>
              <button className="fin-link" disabled={busy} onClick={discard}>
                <X size={16} /> Descartar
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
