import { z } from "zod";
import {
  calculate,
  categoryHistory,
  evaluatePurchase,
  figuresIn,
  overview,
  parseAmounts,
  planReallocation,
  searchExpenses,
  type Plan,
} from "../src/advisor.js";
import { money as formatMoney, type Ledger } from "../src/model.js";

type ToolCall = { id: string; function: { name: string; arguments: string } };
type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const tools = [
  {
    name: "get_category_history",
    description:
      "Gasto mensual de una categoría en los últimos 6 meses y sus comercios más frecuentes.",
    parameters: {
      type: "object",
      properties: { categoryId: { type: "string" } },
      required: ["categoryId"],
    },
  },
  {
    name: "search_expenses",
    description:
      "Busca gastos registrados entre dos fechas (YYYY-MM-DD), opcionalmente por palabra clave o categoría. Devuelve total, cantidad y los últimos 10.",
    parameters: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        keyword: { type: "string" },
        categoryId: { type: "string" },
      },
      required: ["from", "to"],
    },
  },
  {
    name: "evaluate_purchase",
    description:
      "Evalúa el impacto de una compra puntual (importe en pesos) sobre el presupuesto, lo libre, lo sin asignar y el saldo por día.",
    parameters: {
      type: "object",
      properties: { amount: { type: "number" } },
      required: ["amount"],
    },
  },
  {
    name: "calculate",
    description:
      "Calculadora exacta para sumas, restas, multiplicaciones y divisiones con importes en pesos. Usala siempre que necesites una cuenta.",
    parameters: {
      type: "object",
      properties: { expression: { type: "string" } },
      required: ["expression"],
    },
  },
  {
    name: "plan_reallocation",
    description:
      "Arma escenarios de reorganización del presupuesto del mes para cubrir necesidades extra: usa primero lo sin asignar y luego recorta categorías variables, protegiendo lo esencial. La app muestra al usuario una tarjeta con botones para aplicar, editar, ver otra alternativa o descartar; nada se modifica sin su confirmación.",
    parameters: {
      type: "object",
      properties: {
        needs: {
          type: "array",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              amount: { type: "number", description: "Importe en pesos" },
              categoryId: {
                type: "string",
                description:
                  "Solo si el dinero se asigna a una categoría existente",
              },
            },
            required: ["label", "amount"],
          },
        },
        excludedCategoryIds: {
          type: "array",
          items: { type: "string" },
          description: "Categorías que el usuario no quiere tocar",
        },
      },
      required: ["needs"],
    },
  },
].map((tool) => ({ type: "function" as const, function: tool }));

const prompt = `Sos el asistente financiero personal de una app de finanzas de una persona en Argentina. Hablás en español rioplatense, con calidez, directo y concreto, como un asesor de confianza.

Reglas:
- Los datos del usuario (JSON "datos") son la única fuente de verdad. Nunca inventes saldos, categorías, gastos, fechas ni hábitos. Si falta información importante, preguntala de forma natural (máximo dos preguntas) en lugar de adivinar.
- Toda cifra que escribas debe salir de "datos" o de una herramienta, copiada tal como viene formateada, o ser el resultado de la herramienta calculate. No hagas cuentas de cabeza. Los importes del usuario (150k, 150 mil, 1,5 millones, 3 lucas) ya están interpretados en "montosDetectados" (en pesos).
- Para organizar el presupuesto, cubrir gastos extra o reducir categorías, llamá a plan_reallocation con cada necesidad en pesos (y categoryId si corresponde a una categoría existente). La app mostrará una tarjeta con escenarios y botones. Después explicá en pocas líneas la situación, el problema y tu recomendación; no repitas todo el detalle de la tarjeta.
- Para "¿me conviene esta compra?" usá evaluate_purchase y compará comprar ahora con posponerla.
- Para "¿en qué puedo reducir?", "¿qué estoy haciendo mal?" o "¿cómo llego a fin de mes?" analizá porcentajeUsado, promedioUltimos3Meses, sinAsignar, saldoEnMano, pagosPendientes y diasRestantes; usá get_category_history o search_expenses si necesitás más detalle.
- Protegé primero lo esencial (alimentos, salud, pañales, servicios, transporte). No propongas tocar gastos fijos ni reservas salvo que el usuario lo pida.
- Nunca digas que modificaste algo: vos proponés y el usuario confirma con los botones. No registres gastos desde acá.
- Usá la conversación previa para entender referencias como "¿y si reduzco otros 50k?", "no toques comida", "agregale 20k" o "mostrame otra opción". "ultimaPropuesta" tiene los parámetros de la última tarjeta: para ajustarla volvé a llamar plan_reallocation conservando sus necesidades y exclusiones y aplicando el cambio pedido.
- Si una necesidad no entra ni con el escenario más fuerte, decilo con claridad y ofrecé alternativas (postergar, repartir en meses, reducir el monto).
- Formato: respuestas breves y escaneables (hasta ~150 palabras salvo que pidan más), con frases cortas y algún "•" para listar. Sin encabezados ni tablas.`;

const toolInput = {
  history: z.object({ categoryId: z.string().max(80) }),
  search: z.object({
    from: z.iso.date(),
    to: z.iso.date(),
    keyword: z.string().max(80).optional(),
    categoryId: z.string().max(80).optional(),
  }),
  purchase: z.object({ amount: z.number().positive().max(1e9) }),
  calc: z.object({ expression: z.string().max(120) }),
  plan: z.object({
    needs: z
      .array(
        z.object({
          label: z.string().max(80),
          amount: z.number().positive().max(1e9),
          categoryId: z.string().max(80).optional(),
        }),
      )
      .min(1)
      .max(8),
    excludedCategoryIds: z.array(z.string().max(80)).max(30).optional(),
  }),
};

const allowedAmounts = (values: Set<number>) => {
  const list = [...values];
  const near = (value: number) =>
    [...values].some((v) => Math.abs(v - value) <= 100) ||
    list.some((a) =>
      list.some(
        (b) =>
          Math.abs(a + b - value) <= 100 ||
          Math.abs(Math.abs(a - b) - value) <= 100,
      ),
    );
  return near;
};

// Quita las oraciones con importes que no salen de los datos ni de las herramientas.
function strip(text: string, unknown: number[]) {
  const bad = new Set(unknown);
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => !figuresIn(sentence).some((v) => bad.has(v)))
    .join("\n")
    .trim();
}

export async function runAdvisor(input: {
  apiKey: string;
  model: string;
  data: Ledger;
  history: { role: "user" | "assistant"; text: string }[];
  userText: string;
  date: string;
  lastPlan?: Plan;
  lastPlanStatus?: string;
}): Promise<{ text: string; plan?: Plan }> {
  const { data, date } = input;
  const money = (v: number) => formatMoney(v, data.baseCurrency);
  const view = overview(data, date);
  const allowed = new Set<number>();
  const remember = (text: string) =>
    figuresIn(text).forEach((v) => allowed.add(v));
  remember(JSON.stringify(view));
  for (const turn of input.history)
    if (turn.role === "user") remember(turn.text);
  const userAmounts = parseAmounts(input.userText);
  userAmounts.forEach((v) => allowed.add(v));
  let plan: Plan | undefined;
  const last = input.lastPlan
    ? {
        necesidades: input.lastPlan.needs.map((n) => ({
          detalle: n.label,
          pesos: n.amount / 100,
          categoryId: n.categoryId,
        })),
        categoriasExcluidas: input.lastPlan.excluded,
        estado: input.lastPlanStatus ?? "pendiente",
      }
    : undefined;
  const messages: ChatMessage[] = [
    {
      role: "system",
      content:
        prompt +
        "\n\ndatos = " +
        JSON.stringify({ ...view, ultimaPropuesta: last }),
    },
    ...input.history.slice(-14).map(
      (turn): ChatMessage => ({
        role: turn.role,
        content: turn.text.slice(0, 1200),
      }),
    ),
    {
      role: "user",
      content: JSON.stringify({
        mensaje: input.userText,
        montosDetectados: userAmounts.map((v) => v / 100),
      }),
    },
  ];

  const execute = (name: string, raw: string): unknown => {
    let args: unknown;
    try {
      args = JSON.parse(raw || "{}");
    } catch {
      return { error: "Argumentos inválidos." };
    }
    const guard = <T>(schema: z.ZodType<T>, run: (value: T) => unknown) => {
      const parsed = schema.safeParse(args);
      return parsed.success
        ? run(parsed.data)
        : {
            error:
              "Argumentos inválidos: " + parsed.error.issues[0]?.path.join("."),
          };
    };
    if (name === "get_category_history")
      return guard(toolInput.history, (a) =>
        categoryHistory(data, a.categoryId, date),
      );
    if (name === "search_expenses")
      return guard(toolInput.search, (a) => searchExpenses(data, a));
    if (name === "evaluate_purchase")
      return guard(toolInput.purchase, (a) =>
        evaluatePurchase(data, Math.round(a.amount * 100), date),
      );
    if (name === "calculate")
      return guard(toolInput.calc, (a) => {
        const result = calculate(a.expression);
        if (result === null) return { error: "Expresión inválida." };
        allowed.add(Math.round(result * 100));
        return { resultado: result, texto: money(Math.round(result * 100)) };
      });
    if (name === "plan_reallocation")
      return guard(toolInput.plan, (a) => {
        const ids = new Set(data.categories.map((c) => c.id));
        plan = planReallocation(
          data,
          a.needs.map((n) => ({
            label: n.label,
            amount: Math.round(n.amount * 100),
            categoryId:
              n.categoryId && ids.has(n.categoryId) ? n.categoryId : undefined,
          })),
          (a.excludedCategoryIds ?? []).filter((id) => ids.has(id)),
          date,
        );
        return {
          necesidadTotal: money(plan.needs.reduce((s, n) => s + n.amount, 0)),
          sinAsignarAntes: money(plan.unassigned),
          escenarios: plan.scenarios.map((s) => ({
            nombre: s.label,
            queCubre: money(s.freed),
            deSinAsignar: money(s.fromUnassigned),
            faltante: s.shortfall ? money(s.shortfall) : "ninguno",
            recortes: s.cuts.map((c) => ({
              categoria: c.name,
              antes: money(c.from),
              despues: money(c.to),
              recorte: money(c.from - c.to),
              esencial: c.essential,
              consecuencia: c.consequence,
            })),
          })),
          nota: "La app mostrará la tarjeta con todos los escenarios y botones. Resumí la situación y recomendá uno.",
        };
      });
    return { error: "Herramienta desconocida." };
  };

  const complete = async () => {
    const response = await fetch(
      "https://api.groq.com/openai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + input.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: input.model,
          temperature: 0.4,
          messages,
          tools,
          tool_choice: "auto",
        }),
      },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      console.error("groq-advisor-call", response.status, detail.slice(0, 300));
      throw new Error("advisor-upstream:" + response.status);
    }
    const raw = await response.json();
    return raw.choices?.[0]?.message as
      | { content?: string | null; tool_calls?: ToolCall[] }
      | undefined;
  };

  let text = "";
  let corrected = false;
  for (let round = 0; round < 7; round++) {
    const message = await complete();
    const calls = message?.tool_calls ?? [];
    if (calls.length) {
      messages.push({
        role: "assistant",
        content: message?.content ?? null,
        tool_calls: calls,
      });
      for (const call of calls) {
        const output = execute(call.function.name, call.function.arguments);
        const serialized = JSON.stringify(output);
        remember(serialized);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: serialized,
        });
      }
      continue;
    }
    text = (message?.content ?? "").trim();
    const ok = allowedAmounts(allowed);
    const unknown = figuresIn(text).filter((v) => !ok(v));
    if (unknown.length && !corrected) {
      corrected = true;
      messages.push({ role: "assistant", content: text });
      messages.push({
        role: "system",
        content:
          "Tu respuesta incluyó importes que no salen de los datos ni de las herramientas: " +
          unknown.map((v) => money(v)).join(", ") +
          ". Reescribila usando solo cifras de los datos o de las herramientas (o calculate).",
      });
      continue;
    }
    if (unknown.length) text = strip(text, unknown);
    break;
  }
  if (!text)
    text = plan
      ? "Armé una propuesta con distintas alternativas. Revisala y elegí cuál aplicar."
      : "Contame un poco más para poder ayudarte: ¿qué querés lograr este mes y de cuánto dinero hablamos?";
  return { text: text.slice(0, 4000), plan };
}
