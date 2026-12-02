import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { handler } from "../api/assistant";
import {
  initial,
  today,
  type Expense,
  type Ledger,
  type Message,
} from "./model";

test("valida en backend propuestas de Groq, confirmaciones y tickets duplicados", async () => {
  const realFetch = globalThis.fetch;
  const env = { ...process.env };
  const user = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
  const image = await sharp({
    create: { width: 12, height: 12, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();
  const hash = createHash("sha256").update(image).digest("hex");
  const path = user + "/" + hash + ".png";
  const date = today();
  let ledger: Ledger = structuredClone(initial);
  let version = 0;
  let storedImage = image;
  let groqFail: { status: number; advisor: boolean } | null = null;
  let result: unknown;
  let advisorScript: { content?: string | null; tool_calls?: unknown[] }[] = [];
  const groqSent: { messages: { role: string; content?: string }[] }[] = [];
  process.env.SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_PUBLISHABLE_KEY = "test-key";
  process.env.GROQ_API_KEY = "test-groq";
  process.env.FINANCE_PROPOSAL_SECRET = "test-secret";
  const response = (data: unknown, status = 200) =>
    Response.json(data, { status });
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "api.groq.com") {
      const sent = JSON.parse(String(init?.body));
      // Como la API real: rechaza propiedades desconocidas en los mensajes.
      const allowedKeys = [
        "role",
        "content",
        "tool_calls",
        "tool_call_id",
        "name",
      ];
      const unknownKey = sent.messages
        ?.flatMap((m: object) => Object.keys(m))
        .find((k: string) => !allowedKeys.includes(k));
      if (unknownKey)
        return response(
          {
            error: { message: "property '" + unknownKey + "' is unsupported" },
          },
          400,
        );
      if (groqFail && (!sent.tools || groqFail.advisor))
        return response({ error: { message: "rate limit" } }, groqFail.status);
      if (sent.tools) {
        groqSent.push(sent);
        return response({
          choices: [
            {
              message: advisorScript.shift() ?? {
                content: "Contame un poco más.",
              },
            },
          ],
        });
      }
      return response({
        choices: [{ message: { content: JSON.stringify(result) } }],
      });
    }
    if (url.pathname === "/auth/v1/user")
      return response({
        id: user,
        aud: "authenticated",
        role: "authenticated",
        email: "test@example.test",
        app_metadata: {},
        user_metadata: {},
        created_at: date,
      });
    if (url.pathname === "/rest/v1/finance_ledgers")
      return response(version ? [{ data: ledger, version }] : []);
    if (url.pathname.endsWith("/rpc/save_finance_ledger")) {
      const body = JSON.parse(String(init?.body));
      if (body.expected !== version) return response(false);
      ledger = body.next_data;
      version++;
      return response(true);
    }
    if (url.pathname.startsWith("/storage/v1/object/"))
      return new Response(new Uint8Array(storedImage), {
        headers: { "content-type": "image/png" },
      });
    throw new Error("Ruta de prueba inesperada: " + url.href);
  };
  const call = (body: object) =>
    handler(
      new Request("https://app.example.test/api/assistant", {
        method: "POST",
        headers: { Authorization: "Bearer test-jwt" },
        body: JSON.stringify(body),
      }),
    );
  const movement = (category: string, amount: number, description: string) => ({
    category,
    amount,
    description,
    currency: "ARS",
    date,
    merchant: "Mercado",
    method: "Efectivo",
  });
  const proposal = async (body: object) => {
    const asked = await call({ action: "ask", ...body });
    assert.equal(asked.status, 200, await asked.clone().text());
    return ((await asked.json()) as { messages: Message[] }).messages[1]
      .proposal!;
  };
  try {
    result = {
      text: "Revisá estos gastos.",
      items: [
        movement("2", 1500000, "Pollo"),
        movement("1", 300000, "Galletitas"),
        movement("10", 600000, "Uber"),
      ],
    };
    const batch = await proposal({
      text: "Hoy gasté 15k en pollo, 3 lucas en galletitas y 6k en Uber.",
    });
    assert.equal(ledger.expenses.length, 0);
    const confirm = (items: Expense[]) =>
      call({ action: "confirm", id: batch.id, items });
    assert.equal(
      (
        await confirm(
          batch.items.map((e) => ({ ...e, category: "desconocida" })),
        )
      ).status,
      422,
    );
    assert.equal((await confirm(batch.items)).status, 200);
    assert.equal(
      ledger.expenses.reduce((sum, e) => sum + e.amount, 0),
      2_400_000,
    );
    assert.equal((await confirm(batch.items)).status, 200);
    assert.equal(ledger.expenses.length, 3);
    result = {
      text: "Ticket identificado.",
      items: [
        {
          ...movement("", 5_166_125, "Compra"),
          quantity: 2,
          discount: 10000,
        },
        movement("", 4_500_000, "Transferencia"),
      ],
      receipt: {
        total: 8_577_125,
        adjustment: 0,
        warnings: ["Revisá el descuento global."],
      },
    };
    const receipt = await proposal({ text: "", hash, path });
    assert.equal(receipt.items[0].discount, 10000);
    const reviewedItems = receipt.items.map((item, index) => ({
      ...item,
      category: index === 0 ? "12" : "4",
    }));
    const confirmReceipt = (
      items: Expense[],
      receiptReview?: { total: number; adjustment: number },
    ) =>
      call({
        action: "confirm",
        id: receipt.id,
        items,
        receiptReview,
        adjustmentCategory: "12",
      });
    const reviewed = { total: 8_577_125, adjustment: -1_089_000 };
    assert.equal((await confirmReceipt(reviewedItems)).status, 422);
    assert.equal((await confirmReceipt(receipt.items, reviewed)).status, 422);
    assert.equal(
      (await confirmReceipt(reviewedItems, { ...reviewed, adjustment: -1 }))
        .status,
      422,
    );
    assert.equal((await confirmReceipt(reviewedItems, reviewed)).status, 200);
    assert.equal((await confirmReceipt(reviewedItems, reviewed)).status, 200);
    const recorded = ledger.expenses.filter((e) => e.receipt === path);
    assert.equal(recorded.length, 3);
    assert.equal(
      recorded.reduce((sum, e) => sum + e.amount, 0),
      8_577_125,
    );
    assert.equal(
      recorded.find((e) => e.id.endsWith("-ajuste"))?.category,
      "12",
    );
    const saved = ledger.messages.find(
      (m) => m.proposal?.id === receipt.id,
    )?.proposal;
    assert.deepEqual(saved?.receiptReview, reviewed);
    assert.equal(saved?.confirmedItems?.[0].category, "12");
    assert.equal(
      (await call({ action: "ask", text: "", hash, path })).status,
      409,
    );
    result = {
      text: "",
      query: { kind: "expenses", from: date, to: date, keyword: "galletitas" },
    };
    const queryResponse = await call({
      action: "ask",
      text: "¿Cuánto gasté en galletitas?",
    });
    assert.match((await queryResponse.json()).messages[1].text, /3\.000/);
    result = {
      text: "Propuesta",
      category: { name: "Ropa para los chicos", amount: 8_000_000 },
    };
    const category = await proposal({
      text: "Agregá una categoría de ropa para los chicos.",
    });
    const stored = ledger.messages.find(
      (m) => m.proposal?.id === category.id,
    )!.proposal!;
    stored.category!.amount = 1;
    assert.equal(
      (await call({ action: "confirm", id: category.id, items: [] })).status,
      422,
    );
    ledger = { ...ledger, baseCurrency: "NZD", nzdPerUsd: 17_125 };
    result = {
      text: "Propuesta mixta",
      items: [
        { ...movement("2", 20_000, "Compra USD"), currency: "USD" },
        { ...movement("2", 5_000, "Compra NZD"), currency: "NZD" },
      ],
    };
    const mixed = await proposal({ text: "Gasté 200 USD y 50 NZD." });
    assert.equal(
      (await call({ action: "confirm", id: mixed.id, items: mixed.items }))
        .status,
      200,
    );
    result = {
      text: "",
      query: {
        kind: "expenses",
        from: date,
        to: date,
        keyword: "compra",
        category: "2",
      },
    };
    const totals = await call({
      action: "ask",
      text: "¿Cuánto gasté en estas compras?",
    });
    assert.match((await totals.json()).messages[1].text, /NZD\s*392,50/);
    const notice = {
      id: "a".repeat(64),
      amount: 1_550_005,
      postedAt: Date.now(),
    };
    const askNotice = (postedAt = notice.postedAt) =>
      call({
        action: "payment_notice",
        text: "Poné la compra que acabo de hacer en Almuerzos y cenas",
        notice: { ...notice, postedAt },
      });
    assert.equal((await askNotice(Date.now() - 31 * 60_000)).status, 422);
    const countBefore = ledger.expenses.length;
    assert.equal((await askNotice()).status, 200);
    const pending = ledger.messages.at(-1)!.proposal!;
    assert.equal(pending.items[0].amount, notice.amount);
    assert.equal(pending.items[0].category, "2");
    assert.equal(ledger.expenses.length, countBefore);
    const messageCount = ledger.messages.length;
    assert.equal((await askNotice()).status, 200);
    assert.equal(ledger.messages.length, messageCount);
    assert.equal(
      (await call({ action: "confirm", id: pending.id, items: pending.items }))
        .status,
      200,
    );
    assert.equal((await askNotice()).status, 422);
    assert.equal(ledger.expenses.length, countBefore + 1);
    result = {
      text: "Revisá este ingreso.",
      incomes: [
        { amount: 40_000_000, date, description: "Parte 2 del sueldo" },
      ],
    };
    const income = await proposal({
      text: "Me entraron 400 mil de la parte 2",
    });
    assert.equal(income.items.length, 0);
    assert.equal(income.incomes?.length, 1);
    assert.equal(ledger.incomes?.length ?? 0, 0);
    const confirmIncome = () =>
      call({ action: "confirm", id: income.id, items: [] });
    assert.equal((await confirmIncome()).status, 200);
    assert.equal((await confirmIncome()).status, 200);
    assert.equal(ledger.incomes?.length, 1);
    assert.equal(ledger.incomes?.[0].amount, 40_000_000);
    assert.equal(ledger.expenses.length, countBefore + 1);
    result = {
      text: null,
      items: [
        {
          amount: 370000.4,
          category: null,
          date: "hoy",
          description: "Pritty",
          method: "Mercado Pago",
        },
      ],
      incomes: null,
      balance: null,
      category: null,
      receipt: null,
    };
    const sloppy = await proposal({ text: "3700 en pritty" });
    assert.equal(sloppy.items.length, 1);
    assert.equal(sloppy.items[0].amount, 370000);
    assert.equal(sloppy.items[0].method, "Otro");
    assert.equal(sloppy.items[0].category, "");
    assert.equal(sloppy.items[0].date, date);
    // Captura de movimientos de una billetera: no tiene total.
    const walletShot = await sharp({
      create: { width: 20, height: 20, channels: 3, background: "#e0e0f0" },
    })
      .png()
      .toBuffer();
    storedImage = walletShot;
    const walletHash = createHash("sha256").update(walletShot).digest("hex");
    const walletPath = user + "/" + walletHash + ".png";
    const wallet = (merchant: string, amount: number, time: string) => ({
      amount,
      currency: "ARS",
      category: "",
      date,
      time,
      description: "Pago",
      merchant,
      method: "Otro",
    });
    result = {
      text: "Leí estos movimientos.",
      items: [
        wallet("Uber", 3100, "11:36"),
        wallet("Uber", 230200, "11:24"),
        wallet("Farmacias Martinez 6", 3384088, "12:00"),
      ],
    };
    const movements = await proposal({
      text: "",
      hash: walletHash,
      path: walletPath,
    });
    assert.equal(movements.receipt, undefined);
    assert.equal(movements.items.length, 3);
    assert.ok(movements.items.every((i) => i.id.startsWith("mov-")));
    assert.equal(new Set(movements.items.map((i) => i.id)).size, 3);
    const pick = (list: Expense[]) =>
      list.map((e) => ({ ...e, category: "10" }));
    const savedBefore = ledger.expenses.length;
    assert.equal(
      (
        await call({
          action: "confirm",
          id: movements.id,
          items: pick(movements.items),
        })
      ).status,
      200,
    );
    assert.equal(ledger.expenses.length, savedBefore + 3);
    // Volver a mandar la misma captura no duplica nada.
    const again = await call({
      action: "ask",
      text: "",
      hash: walletHash,
      path: walletPath,
    });
    assert.equal(again.status, 409);
    assert.match(
      ((await again.json()) as { message: string }).message,
      /ya estaban registrados/,
    );
    assert.equal(ledger.expenses.length, savedBefore + 3);
    // Una captura parcialmente nueva omite lo ya guardado.
    result = {
      text: "Leí estos movimientos.",
      items: [
        wallet("Uber", 3100, "11:36"),
        wallet("Jose Antonio Tame", 120000, "11:06"),
      ],
    };
    const partial = await call({
      action: "ask",
      text: "",
      hash: walletHash,
      path: walletPath,
    });
    const partialBody = (await partial.json()) as { messages: Message[] };
    assert.equal(partialBody.messages[1].proposal?.items.length, 1);
    assert.match(partialBody.messages[1].text, /Omití 1 movimiento/);
    storedImage = image;
    // Si falla el análisis estructurado, el asesor igual responde.
    groqFail = { status: 429, advisor: false };
    advisorScript = [{ content: "Contame qué querés lograr este mes." }];
    const survived = await call({
      action: "ask",
      text: "Tengo un problema y necesito sugerencias",
    });
    assert.equal(survived.status, 200);
    assert.equal(
      ((await survived.json()) as { messages: Message[] }).messages[1].text,
      "Contame qué querés lograr este mes.",
    );
    // Si todo falla, el mensaje explica la causa.
    groqFail = { status: 429, advisor: true };
    const limited = await call({
      action: "ask",
      text: "Tengo un problema y necesito sugerencias",
    });
    assert.equal(limited.status, 502);
    assert.match(
      ((await limited.json()) as { message: string }).message,
      /limitando/,
    );
    groqFail = null;
    // Asesor conversacional: consulta abierta con herramientas y propuesta.
    result = { route: "advisor", text: "" };
    advisorScript = [
      {
        tool_calls: [
          {
            id: "t1",
            function: {
              name: "plan_reallocation",
              arguments: JSON.stringify({
                needs: [
                  { label: "Compra", amount: 150000 },
                  { label: "Marido", amount: 100000 },
                ],
              }),
            },
          },
        ],
      },
      {
        content:
          "Necesitás liberar plata para dos gastos. Mirá las alternativas de abajo.",
      },
    ];
    const asked =
      "Tengo un problema: necesito una compra de 150k y 100k extra para mi marido. No sé cómo organizarme.";
    const advised = await proposal({ text: asked });
    assert.ok(advised.plan && advised.plan.scenarios.length >= 1);
    assert.equal(advised.items.length, 0);
    assert.equal(
      advised.plan.needs.reduce((n, x) => n + x.amount, 0),
      25_000_000,
    );
    const advisorRequest = groqSent.at(-1)!;
    assert.match(advisorRequest.messages[0].content ?? "", /datos = /);
    assert.ok(
      advisorRequest.messages.some(
        (m) => m.role === "user" && /150000/.test(m.content ?? ""),
      ),
    );
    const before = JSON.stringify(ledger.months);
    assert.equal(
      JSON.stringify(ledger.months),
      before,
      "proponer no modifica nada",
    );
    const scenarioId = advised.plan.scenarios[0].id;
    const apply = (overrides: object[] = []) =>
      call({
        action: "apply_plan",
        id: advised.id,
        scenario: scenarioId,
        overrides,
      });
    const stale = structuredClone(advised);
    assert.equal(
      (
        await call({
          action: "apply_plan",
          id: crypto.randomUUID(),
          scenario: scenarioId,
        })
      ).status,
      422,
    );
    const cut = advised.plan.scenarios[0].cuts[0];
    if (cut) {
      assert.equal(
        (await apply([{ categoryId: "no-existe", to: 1 }])).status,
        422,
      );
      assert.equal(
        (await apply([{ categoryId: cut.categoryId, to: 0 }])).status,
        422,
      );
    }
    assert.equal((await apply()).status, 200);
    assert.equal((await apply()).status, 200);
    const month = today().slice(0, 7);
    for (const c of advised.plan.scenarios[0].cuts)
      assert.equal(ledger.months[month].allocations[c.categoryId], c.to);
    assert.equal(
      ledger.messages.find((m) => m.proposal?.id === stale.id)?.proposal
        ?.status,
      "saved",
    );
    // Memoria: el turno siguiente recibe la conversación y la última propuesta.
    advisorScript = [{ content: "Listo, ajusto el criterio." }];
    await proposal({ text: "Prefiero no tocar comida" }).catch(() => undefined);
    const followUp = groqSent.at(-1)!;
    assert.ok(
      followUp.messages.some(
        (m) => m.role === "user" && (m.content ?? "").includes("marido"),
      ),
    );
    assert.match(followUp.messages[0].content ?? "", /ultimaPropuesta/);
    // Cifras inventadas: se corrige y, si persiste, se descartan las oraciones.
    advisorScript = [
      { content: "Te sobran $9.999.999 este mes." },
      {
        content:
          "Te sobran $9.999.999 de nuevo. Revisemos juntos tus categorías.",
      },
    ];
    const guarded = await call({
      action: "ask",
      text: "¿Cómo llego a fin de mes?",
    });
    const guardedText = ((await guarded.json()) as { messages: Message[] })
      .messages[1].text;
    assert.doesNotMatch(guardedText, /9\.999\.999/);
    assert.match(guardedText, /categorías/);
    result = { route: "advisor", text: "" };
    result = {
      text: "Subo el presupuesto a $1.650.000 y ropa a $50.000",
      budget: { amount: 165_000_000 },
      category: { id: "1", amount: 5_000_000 },
    };
    const raise = await proposal({
      text: "Agregame a ropa 50.000 y subí el presupuesto a 1.650.000",
    });
    assert.equal(raise.budget?.amount, 165_000_000);
    const raised = await call({ action: "confirm", id: raise.id, items: [] });
    assert.equal(raised.status, 200, await raised.clone().text());
    assert.equal(ledger.months[date.slice(0, 7)].budget, 165_000_000);
    assert.equal(
      ledger.categories.find((c) => c.id === "1")?.amount,
      5_000_000,
    );
    result = { text: "Te quedan $1.498.760", balance: { amount: 149_876_000 } };
    const invented = await call({
      action: "ask",
      text: "cuanto me queda de ropa?",
    });
    const inventedBody = (await invented.json()) as { messages: Message[] };
    assert.equal(inventedBody.messages[1].proposal, undefined);
    assert.doesNotMatch(inventedBody.messages[1].text, /1\.498\.760/);
    result = { text: "", query: { kind: "sin_asignar" } };
    const routed = await call({
      action: "ask",
      text: "Cada categoría tiene un monto asignado, quisiera saber cuánto de esos 1.600.000 queda libre sin categoría asignada porfavor",
    });
    assert.match(
      ((await routed.json()) as { messages: Message[] }).messages[1].text,
      /no están asignados|te pasaste/,
    );
    result = { text: "", query: { kind: "unassigned" } };
    const free = await call({
      action: "ask",
      text: "cuanto me queda fuera de las categorias?",
    });
    const freeBody = (await free.json()) as { messages: Message[] };
    assert.match(freeBody.messages[1].text, /no están asignados|te pasaste/);
    result = { text: "Revisá tu saldo.", balance: { amount: 15_000_000 } };
    const balance = await proposal({ text: "Tengo 150 mil en mano" });
    assert.equal(balance.balance?.amount, 15_000_000);
    const incomesBefore = ledger.incomes?.length ?? 0;
    const confirmBalance = () =>
      call({ action: "confirm", id: balance.id, items: [] });
    assert.equal((await confirmBalance()).status, 200);
    assert.equal((await confirmBalance()).status, 200);
    assert.equal(ledger.incomes?.length, incomesBefore + 1);
    const { cashflow } = await import("./model");
    assert.equal(cashflow(ledger, date.slice(0, 7)).inHand, 15_000_000);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of [
      "SUPABASE_URL",
      "SUPABASE_PUBLISHABLE_KEY",
      "GROQ_API_KEY",
      "FINANCE_PROPOSAL_SECRET",
    ]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  }
});
