import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Session } from "@supabase/supabase-js";
import {
  ArrowDown,
  ArrowRight,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  Coins,
  Copy,
  History,
  Image,
  Menu,
  MessageSquarePlus,
  Mic,
  Plus,
  Send,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import {
  balanceAdjustment,
  today,
  money,
  amountInput,
  cents,
  currencies,
  type Chat,
  type Currency,
  type Expense,
  type Ledger,
  type Message,
  type Proposal,
  type ReceiptReview,
} from "./model";
import { icons } from "./icons";
import Markdown from "./Markdown";
import PlanCard, { Bars } from "./PlanCard";
import {
  refersToMercadoPagoNotice,
  type MercadoPagoNotice,
} from "./mercadoPago";
type Props = {
  paymentNotice: MercadoPagoNotice | null;
  dismissPaymentNotice: () => void;
  data: Ledger;
  session: Session | null;
  save: (fn: (data: Ledger) => Ledger) => Promise<void>;
  upload: (file: File) => Promise<{ hash: string; path: string }>;
  notify: (s: string) => void;
  refresh: () => Promise<void>;
  openMenu: () => void;
};
type Dictation = {
  lang: string;
  onresult: (e: {
    results: ArrayLike<ArrayLike<{ transcript: string }>>;
  }) => void;
  onerror: () => void;
  start: () => void;
};
const zone = "America/Argentina/Cordoba";
const clock = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: zone,
});
const dayKey = (at: number) =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: zone }).format(new Date(at));
function dayLabel(key: string) {
  const now = today();
  if (key === now) return "Hoy";
  const before = new Date(now + "T12:00:00Z");
  before.setUTCDate(before.getUTCDate() - 1);
  if (key === before.toISOString().slice(0, 10)) return "Ayer";
  return new Intl.DateTimeFormat("es-AR", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(key + "T12:00:00Z"));
}
const archive = (d: Ledger): Chat => ({
  id: crypto.randomUUID(),
  title:
    d.messages.find((m) => m.role === "user")?.text.slice(0, 70) ||
    "Conversación",
  updatedAt: d.messages.at(-1)?.at ?? Date.now(),
  messages: d.messages,
});
export default function Assistant({
  data,
  session,
  save,
  upload,
  notify,
  refresh,
  paymentNotice,
  dismissPaymentNotice,
  openMenu,
}: Props) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ text: string; file?: File } | null>(
    null,
  );
  const [sheet, setSheet] = useState<"attach" | "history" | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const prompts = [
    "¿Cuánto puedo gastar hoy?",
    "¿Cómo llego a fin de mes?",
    "Necesito gastar de más este mes, ¿cómo me organizo?",
  ];
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current)
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [data.messages.length, busy, pending]);
  useLayoutEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, []);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 132) + "px";
  }, [text]);
  useEffect(() => {
    // En Android el teclado achica el viewport: se oculta la navegación mientras
    // se escribe para que el compositor quede siempre visible.
    let baseline = window.innerHeight;
    const update = () => {
      const typing = document.activeElement === field.current;
      const height = window.visualViewport?.height ?? window.innerHeight;
      if (!typing) baseline = Math.max(window.innerHeight, height);
      document.documentElement.classList.toggle(
        "kb-open",
        typing && baseline - height > 140,
      );
    };
    const viewport = window.visualViewport;
    window.addEventListener("resize", update);
    viewport?.addEventListener("resize", update);
    document.addEventListener("focusout", update);
    return () => {
      window.removeEventListener("resize", update);
      viewport?.removeEventListener("resize", update);
      document.removeEventListener("focusout", update);
      document.documentElement.classList.remove("kb-open");
    };
  }, []);
  async function call(payload: object) {
    if (!session) throw new Error("Iniciá sesión para usar el asistente IA.");
    const res = await fetch("/api/assistant", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + session.access_token,
      },
      body: JSON.stringify(payload),
    });
    const result = await res.json().catch(() => null);
    if (!res.ok)
      throw new Error(
        result?.message || "El backend del asistente no está disponible.",
      );
    return result;
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify(
        e instanceof Error ? e.message : "No se pudo completar la operación.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function ask(value: string, file?: File) {
    if (!value.trim() && !file) return;
    if (!file && paymentNotice && refersToMercadoPagoNotice(value)) {
      proposePayment(value);
      return;
    }
    if (busy) return;
    stick.current = true;
    setFailed(null);
    setPending(file ? "Ticket de compra" : value);
    setText("");
    setBusy(true);
    try {
      if (!session) throw new Error("Iniciá sesión para usar el asistente IA.");
      const attachment = file ? await upload(file) : {};
      await call({ action: "ask", text: value, ...attachment });
      await refresh();
    } catch (e) {
      setFailed({ text: value, file });
      notify(
        e instanceof Error ? e.message : "No se pudo completar la operación.",
      );
    } finally {
      setPending(null);
      setBusy(false);
    }
  }
  function proposePayment(value: string) {
    if (!paymentNotice) return;
    void run(async () => {
      await call({
        action: "payment_notice",
        text: value,
        notice: paymentNotice,
      });
      await refresh();
      dismissPaymentNotice();
      setText("");
    });
  }
  function dictate() {
    const w = window as Window & {
      SpeechRecognition?: new () => Dictation;
      webkitSpeechRecognition?: new () => Dictation;
    };
    const Recognition = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Recognition) {
      notify("El dictado no está disponible en este navegador.");
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "es-AR";
    recognition.onresult = (e) =>
      setText((value) =>
        [value, e.results[0][0].transcript].filter(Boolean).join(" "),
      );
    recognition.onerror = () =>
      notify(
        "No se pudo acceder al dictado. Revisá los permisos del micrófono.",
      );
    recognition.start();
  }
  function copy(value: string) {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => notify("Respuesta copiada."))
      .catch(() => notify("No se pudo copiar el texto."));
  }
  const chats = [...(data.chats ?? [])].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  const newChat = () =>
    void run(async () => {
      await save((d) =>
        d.messages.length
          ? {
              ...d,
              chats: [archive(d), ...(d.chats ?? [])].slice(0, 100),
              messages: [],
            }
          : d,
      );
      setSheet(null);
      stick.current = true;
    });
  const openChat = (id: string) =>
    void run(async () => {
      await save((d) => {
        const target = d.chats?.find((c) => c.id === id);
        if (!target) return d;
        const rest = (d.chats ?? []).filter((c) => c.id !== id);
        return {
          ...d,
          chats: (d.messages.length ? [archive(d), ...rest] : rest).slice(
            0,
            100,
          ),
          messages: target.messages,
        };
      });
      setSheet(null);
      stick.current = true;
    });
  const mark = (id: string, status: "discarded") =>
    save((d) => ({
      ...d,
      messages: d.messages.map((x) =>
        x.id === id && x.proposal && !x.proposal.status
          ? { ...x, proposal: { ...x.proposal, status } }
          : x,
      ),
    }));
  let lastDay = "";
  const rows = data.messages.map((m: Message) => {
    const key = m.at ? dayKey(m.at) : "";
    const separator = key && key !== lastDay ? key : "";
    if (key) lastDay = key;
    return { m, separator };
  });
  return (
    <section className="chat-screen">
      <header className="chat-head">
        <button
          className="chat-icon chat-menu"
          aria-label="Abrir menú"
          onClick={openMenu}
        >
          <Menu size={24} />
        </button>
        <Sparkles className="chat-spark" size={30} strokeWidth={1.6} />
        <h1>Asistente financiero</h1>
        <button
          className="chat-icon chat-history"
          aria-label="Historial de conversaciones"
          onClick={() => setSheet("history")}
        >
          <History size={22} />
        </button>
      </header>
      <div className="chat-main">
        <div
          className="chat-log"
          ref={log}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
            stick.current = near;
            setAtBottom(near);
          }}
        >
          {paymentNotice && (
            <div className="payment-notice">
              <strong>
                Último aviso de Mercado Pago · {money(paymentNotice.amount)}
              </strong>
              <p className="muted">
                Decí en qué categoría querés registrarlo o revisá el movimiento.
              </p>
              <div className="actions">
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    proposePayment("Revisar el último aviso de Mercado Pago")
                  }
                >
                  Revisar movimiento
                </button>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={dismissPaymentNotice}
                >
                  Ocultar
                </button>
              </div>
            </div>
          )}
          {!data.messages.length && !pending && (
            <div className="chat-empty">
              <span className="chat-empty-icon">
                <Sparkles size={26} />
              </span>
              <h2>¿En qué te ayudo hoy?</h2>
              <p>
                Contame qué compraste, adjuntá un ticket o pedime ayuda para
                organizar tu presupuesto.
              </p>
              <div className="chat-suggestions">
                {prompts.map((p) => (
                  <button key={p} disabled={busy} onClick={() => void ask(p)}>
                    {p}
                    <ArrowRight size={15} />
                  </button>
                ))}
              </div>
            </div>
          )}
          {rows.map(({ m, separator }) => (
            <div key={m.id} className="chat-row">
              {separator && (
                <div className="chat-day">
                  <span>{dayLabel(separator)}</span>
                </div>
              )}
              {m.role === "user" ? (
                <div className="msg user">
                  <div className="bubble">
                    <p>{m.text}</p>
                    {m.at && (
                      <span className="msg-time">
                        {clock.format(m.at)} <CheckCheck size={15} />
                      </span>
                    )}
                  </div>
                </div>
              ) : (
                <div className="msg assistant">
                  {m.text && (
                    <div className="assistant-line">
                      <span className="chat-avatar" aria-hidden="true">
                        <Sparkles size={22} />
                      </span>
                      <div className="assistant-text">
                        <Markdown text={m.text} />
                        <div className="msg-meta">
                          {m.at && <span>{clock.format(m.at)}</span>}
                          <button
                            aria-label="Copiar respuesta"
                            onClick={() => copy(m.text)}
                          >
                            <Copy size={14} />
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {m.proposal?.plan && (
                    <PlanCard
                      proposal={m.proposal}
                      data={data}
                      busy={busy}
                      apply={(scenario, overrides) =>
                        void run(async () => {
                          await call({
                            action: "apply_plan",
                            id: m.proposal!.id,
                            scenario,
                            overrides,
                          });
                          await refresh();
                          notify("Presupuesto reorganizado.");
                        })
                      }
                      another={() => void ask("Mostrame otra opción")}
                      discard={() => void run(() => mark(m.id, "discarded"))}
                    />
                  )}
                  {m.proposal && !m.proposal.plan && (
                    <ProposalCard
                      proposal={m.proposal}
                      data={data}
                      busy={busy}
                      confirm={(items, adjustmentCategory, receiptReview) =>
                        void run(async () => {
                          await call({
                            action: "confirm",
                            id: m.proposal!.id,
                            items,
                            adjustmentCategory,
                            receiptReview,
                          });
                          await refresh();
                          notify("Cambios guardados.");
                        })
                      }
                      discard={() => void run(() => mark(m.id, "discarded"))}
                    />
                  )}
                </div>
              )}
            </div>
          ))}
          {pending && (
            <div className="chat-row">
              <div className="msg user">
                <div className="bubble sending">
                  <p>{pending}</p>
                  <span className="msg-time">Enviando…</span>
                </div>
              </div>
            </div>
          )}
          {busy && (
            <div className="chat-row">
              <div className="msg assistant">
                <div className="assistant-line">
                  <span className="chat-avatar" aria-hidden="true">
                    <Sparkles size={22} />
                  </span>
                  <div
                    className="typing"
                    role="status"
                    aria-label="Preparando respuesta"
                  >
                    <i />
                    <i />
                    <i />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
        {!atBottom && (
          <button
            className="chat-down"
            aria-label="Ir al último mensaje"
            onClick={() => {
              stick.current = true;
              log.current?.scrollTo({
                top: log.current.scrollHeight,
                behavior: "smooth",
              });
            }}
          >
            <ArrowDown size={18} />
          </button>
        )}
      </div>
      {failed && (
        <div className="chat-error" role="alert">
          <span>No se pudo enviar el mensaje.</span>
          <button
            onClick={() => {
              const again = failed;
              setFailed(null);
              void ask(again.text, again.file);
            }}
          >
            Reintentar
          </button>
          <button aria-label="Cerrar" onClick={() => setFailed(null)}>
            <X size={15} />
          </button>
        </div>
      )}
      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
      >
        <button
          type="button"
          className="chat-plus"
          aria-label="Adjuntar"
          disabled={busy}
          onClick={() => setSheet("attach")}
        >
          <Plus size={26} />
        </button>
        <textarea
          ref={field}
          aria-label="Mensaje"
          placeholder="Escribí un mensaje…"
          maxLength={1500}
          rows={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              window.matchMedia("(pointer: fine)").matches
            ) {
              e.preventDefault();
              void ask(text);
            }
          }}
        />
        <button
          type="button"
          className="chat-mic"
          aria-label="Dictar mensaje"
          onClick={dictate}
        >
          <Mic size={24} />
        </button>
        <button
          className="chat-send"
          aria-label="Enviar"
          disabled={busy || !text.trim()}
        >
          <Send size={22} />
        </button>
        <input
          ref={camera}
          type="file"
          hidden
          aria-label="Fotografiar ticket"
          accept="image/*"
          capture="environment"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void ask("", f);
            e.target.value = "";
          }}
        />
        <input
          ref={gallery}
          type="file"
          hidden
          aria-label="Subir ticket"
          accept="image/jpeg,image/png,image/webp"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void ask("", f);
            e.target.value = "";
          }}
        />
      </form>
      {sheet &&
        createPortal(
          <div className="chat-sheet-backdrop" onClick={() => setSheet(null)}>
            <div
              className={"chat-sheet " + sheet}
              role="dialog"
              aria-modal="true"
              aria-label={sheet === "attach" ? "Adjuntar" : "Historial"}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="sheet-grip" />
              {sheet === "attach" ? (
                <>
                  <h2>Adjuntar</h2>
                  <button
                    className="sheet-option"
                    onClick={() => {
                      setSheet(null);
                      camera.current?.click();
                    }}
                  >
                    <span>
                      <Camera size={22} />
                    </span>
                    <div>
                      <b>Fotografiar ticket</b>
                      <small>Sacá una foto y lo registro por vos</small>
                    </div>
                  </button>
                  <button
                    className="sheet-option"
                    onClick={() => {
                      setSheet(null);
                      gallery.current?.click();
                    }}
                  >
                    <span>
                      <Image size={22} />
                    </span>
                    <div>
                      <b>Elegir de la galería</b>
                      <small>JPG, PNG o WebP</small>
                    </div>
                  </button>
                </>
              ) : (
                <>
                  <div className="sheet-title">
                    <h2>Conversaciones</h2>
                    <button aria-label="Cerrar" onClick={() => setSheet(null)}>
                      <X size={20} />
                    </button>
                  </div>
                  <button
                    className="sheet-new"
                    disabled={busy || !data.messages.length}
                    onClick={newChat}
                  >
                    <MessageSquarePlus size={20} /> Nueva conversación
                  </button>
                  <div className="sheet-list">
                    {data.messages.length > 0 && (
                      <div className="sheet-chat current">
                        <b>
                          {data.messages.find((m) => m.role === "user")?.text ||
                            "Conversación actual"}
                        </b>
                        <small>
                          Conversación actual · {data.messages.length} mensajes
                        </small>
                      </div>
                    )}
                    {chats.map((c) => (
                      <button
                        className="sheet-chat"
                        key={c.id}
                        disabled={busy}
                        onClick={() => openChat(c.id)}
                      >
                        <b>{c.title}</b>
                        <small>
                          {dayLabel(dayKey(c.updatedAt))} · {c.messages.length}{" "}
                          mensajes
                        </small>
                      </button>
                    ))}
                    {!chats.length && !data.messages.length && (
                      <p className="muted">Todavía no hay conversaciones.</p>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}
function ProposalCard({
  proposal,
  data,
  busy,
  confirm,
  discard,
}: {
  proposal: Proposal;
  data: Ledger;
  busy: boolean;
  confirm: (
    items: Expense[],
    adjustmentCategory: string,
    receiptReview?: ReceiptReview,
  ) => void;
  discard: () => void;
}) {
  const [draftItems, setItems] = useState(proposal.items);
  const items = proposal.confirmedItems ?? draftItems;
  const [draftAdjustment, setAdjustment] = useState(
    proposal.receipt?.adjustment ?? 0,
  );
  const [editing, setEditing] = useState(false);
  const [adjustmentCategory, setAdjustmentCategory] = useState("");
  const totals = items.reduce(
    (a, i) => ({ ...a, [i.currency]: a[i.currency] + i.amount }),
    { ARS: 0, USD: 0, NZD: 0 },
  );
  const cats = data.categories.filter((c) => !c.archived);
  const categoriesMissing = items.some(
    (e) => !cats.some((c) => c.id === e.category),
  );
  const adjustment = proposal.receiptReview?.adjustment ?? draftAdjustment;
  const receiptCurrency = proposal.items[0]?.currency ?? "ARS";
  const total = totals[receiptCurrency] + adjustment;
  const detectedTotal = proposal.receipt?.total;
  const hasDifference = detectedTotal !== undefined && detectedTotal !== total;
  const validReceipt =
    !proposal.receipt ||
    (Number.isSafeInteger(total) &&
      total > 0 &&
      items.every((item) => item.currency === receiptCurrency));
  const edit = (index: number, patch: Partial<Expense>) =>
    setItems((values) =>
      values.map((item, i) => (index === i ? { ...item, ...patch } : item)),
    );
  const [open, setOpen] = useState(false);
  const title = (
    <>
      {proposal.receipt
        ? "Revisión del comprobante"
        : proposal.category
          ? "Cambio de categoría"
          : proposal.budget && !proposal.items.length
            ? "Presupuesto mensual"
            : proposal.balance
              ? "Corregir saldo en mano"
              : proposal.incomes && !proposal.items.length
                ? "Ingresos propuestos"
                : "Gastos propuestos"}
    </>
  );
  const heroLabel =
    proposal.budget && !proposal.items.length
      ? "Nuevo presupuesto del mes"
      : proposal.balance
        ? "Saldo real"
        : proposal.incomes?.length && !items.length
          ? "Total a registrar"
          : proposal.category && !items.length
            ? proposal.category.name
            : "Total a registrar";
  const heroAmount =
    proposal.budget && !proposal.items.length
      ? money(proposal.budget.amount, data.baseCurrency)
      : proposal.balance
        ? money(proposal.balance.amount, data.baseCurrency)
        : proposal.incomes?.length && !items.length
          ? money(
              proposal.incomes.reduce((n, x) => n + x.amount, 0),
              data.baseCurrency,
            )
          : proposal.category && !items.length
            ? money(proposal.category.amount, proposal.category.currency)
            : proposal.receipt
              ? money(total, receiptCurrency)
              : currencies
                  .filter((currency) => totals[currency] !== 0)
                  .map((currency) => money(totals[currency], currency))
                  .join(" + ") || money(0, data.baseCurrency);
  const subtitle = items.length
    ? items.length + (items.length === 1 ? " movimiento" : " movimientos")
    : proposal.incomes?.length
      ? "Ingreso"
      : "Revisá antes de guardar";
  const grand = items.reduce((n, e) => n + Math.abs(e.amount), 0);
  const header = (
    <div className="fin-head">
      <span className="fin-icon">
        <Coins size={28} strokeWidth={1.6} />
      </span>
      <div>
        <h3>{title}</h3>
        <p>{subtitle}</p>
      </div>
      {proposal.status && (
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
  if (proposal.status && !open)
    return (
      <div className="fin-card compact">
        {header}
        <p className="fin-status">
          {proposal.status === "saved" ? (
            <>
              <Check size={15} /> Guardado · {heroAmount}
            </>
          ) : (
            "Descartado"
          )}
        </p>
      </div>
    );
  return (
    <div className="fin-card">
      {header}
      <div className="fin-hero">
        <div>
          <small>{heroLabel}</small>
          <strong>{heroAmount}</strong>
        </div>
        <Bars />
      </div>
      {proposal.balance && (
        <p className="fin-hint">
          {(() => {
            const adjustment = balanceAdjustment(
              data,
              proposal.balance.amount,
              today(),
              "preview",
            );
            return adjustment
              ? "Ajuste de " + money(adjustment.amount, data.baseCurrency)
              : "Ya coincide con la app";
          })()}
        </p>
      )}
      {proposal.incomes?.map((income) => (
        <div className="proposal-item" key={income.id}>
          <span className="fin-tile">
            <Coins size={22} strokeWidth={1.6} />
          </span>
          <div className="fin-row-body">
            <div className="fin-row-top">
              <span>{income.description || "Ingreso"}</span>
              <b>{money(income.amount, data.baseCurrency)}</b>
            </div>
            <small>{income.date}</small>
          </div>
        </div>
      ))}
      {items.map((item, i) => (
        <div className="proposal-item" key={item.id}>
          {editing ? (
            <div className="form-grid">
              <label>
                Producto o descripción
                <input
                  value={item.description}
                  onChange={(e) => edit(i, { description: e.target.value })}
                />
              </label>
              <label>
                Importe ({item.currency})
                <input
                  inputMode="decimal"
                  defaultValue={amountInput(item.amount)}
                  onChange={(e) =>
                    edit(i, { amount: cents(e.target.value) || 0 })
                  }
                />
              </label>
              {!proposal.receipt && (
                <label>
                  Moneda
                  <select
                    value={item.currency}
                    onChange={(e) =>
                      edit(i, { currency: e.target.value as Currency })
                    }
                  >
                    {currencies.map((currency) => (
                      <option key={currency}>{currency}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Categoría
                <select
                  value={item.category}
                  onChange={(e) => edit(i, { category: e.target.value })}
                >
                  <option value="">Elegí una categoría</option>
                  {cats.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Fecha
                <input
                  type="date"
                  value={item.date}
                  onChange={(e) => edit(i, { date: e.target.value })}
                />
              </label>
              <label>
                Comercio
                <input
                  value={item.merchant}
                  onChange={(e) => edit(i, { merchant: e.target.value })}
                />
              </label>
            </div>
          ) : (
            <>
              <span className="fin-tile">
                {(() => {
                  const key = cats.find((c) => c.id === item.category)?.icon as
                    | keyof typeof icons
                    | undefined;
                  const Icon = (key && icons[key]) || Tag;
                  return <Icon size={22} strokeWidth={1.6} />;
                })()}
              </span>
              <div className="fin-row-body">
                <div className="fin-row-top">
                  <span>
                    {item.description ||
                      cats.find((c) => c.id === item.category)?.name ||
                      "Gasto"}
                  </span>
                  <b>{money(item.amount, item.currency)}</b>
                </div>
                {items.length > 1 && (
                  <div className="fin-progress" aria-hidden="true">
                    <span
                      style={{
                        width:
                          (grand ? (Math.abs(item.amount) / grand) * 100 : 0) +
                          "%",
                      }}
                    />
                  </div>
                )}
                <small>
                  {cats.find((c) => c.id === item.category)?.name ||
                    "Categoría por elegir"}{" "}
                  · {item.date}
                  {"quantity" in item && item.quantity
                    ? " · " + item.quantity + " u."
                    : ""}
                  {"discount" in item &&
                  typeof item.discount === "number" &&
                  item.discount > 0
                    ? " · Descuento " + money(item.discount, item.currency)
                    : ""}
                </small>
              </div>
            </>
          )}
        </div>
      ))}
      {proposal.receipt && (
        <>
          {!!adjustment && (
            <label>
              Ajuste de {money(adjustment, receiptCurrency)}
              <select
                value={adjustmentCategory}
                onChange={(e) => setAdjustmentCategory(e.target.value)}
                disabled={!!proposal.status}
              >
                <option value="">Usar la primera categoría</option>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!proposal.status && hasDifference && (
            <div className="receipt-note">
              <p className="muted">
                La lectura de la imagen difiere de los movimientos. Revisá los
                importes antes de confirmar.
              </p>
              {detectedTotal !== undefined && (
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() =>
                    setAdjustment(detectedTotal - totals[receiptCurrency])
                  }
                >
                  Aplicar diferencia como ajuste
                </button>
              )}
            </div>
          )}
          {!proposal.status && !!adjustment && (
            <button
              className="text-button"
              disabled={busy}
              onClick={() => setAdjustment(0)}
            >
              Quitar ajuste
            </button>
          )}
          {!proposal.status && !validReceipt && (
            <p className="error">
              El total a registrar debe ser positivo y usar una sola moneda.
            </p>
          )}
          {proposal.receipt.warnings.map((w, i) => (
            <p className="error" key={i}>
              {w}
            </p>
          ))}
        </>
      )}
      {!proposal.status && categoriesMissing && (
        <p className="error">
          Elegí una categoría para cada movimiento en Editar.
        </p>
      )}
      {proposal.status ? (
        <p className="fin-status">
          {proposal.status === "saved" ? "Guardado" : "Descartado"}
        </p>
      ) : (
        <div className="fin-actions">
          <button
            className="fin-btn solid"
            disabled={
              busy ||
              !validReceipt ||
              categoriesMissing ||
              items.some((e) => !e.date || e.amount <= 0)
            }
            onClick={() =>
              confirm(
                items,
                adjustmentCategory,
                proposal.receipt ? { total, adjustment } : undefined,
              )
            }
          >
            Confirmar <Check size={20} />
          </button>
          {items.length > 0 && (
            <button
              className="fin-btn ghost"
              disabled={busy}
              onClick={() => setEditing(!editing)}
            >
              {editing ? "Listo" : "Editar"}
            </button>
          )}
          <button className="fin-link" disabled={busy} onClick={discard}>
            <X size={16} /> Descartar
          </button>
        </div>
      )}
    </div>
  );
}
