import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "./Markdown";

const html = (text: string) =>
  renderToStaticMarkup(createElement(Markdown, { text }));

test("el Markdown del chat nunca inserta HTML crudo", () => {
  const out = html(
    "<script>alert(1)</script> **negrita** <img src=x onerror=alert(1)>",
  );
  assert.doesNotMatch(out, /<script|<img/);
  assert.match(out, /&lt;script&gt;/);
  assert.match(out, /<strong>negrita<\/strong>/);
});

test("renderiza listas, encabezados y tablas", () => {
  const out = html(
    "# Plan\n\n- uno\n- dos\n\n1. a\n2. b\n\n| A | B |\n|---|---|\n| 1 | 2 |",
  );
  assert.match(out, /<ul><li>uno<\/li><li>dos<\/li><\/ul>/);
  assert.match(out, /<ol><li>a<\/li><li>b<\/li><\/ol>/);
  assert.match(out, /<th>A<\/th>/);
  assert.match(out, /<td>2<\/td>/);
  assert.match(out, /md-heading/);
});
