import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Vercel ejecuta api/, server/ y lo que importan como ESM de Node: los imports
// relativos necesitan extensión .js. Un olvido tumba la función al arrancar.
test("los módulos que corren en el servidor importan con extensión .js", () => {
  const files = [
    ...readdirSync("api", { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => join("api", f)),
    ...readdirSync("server").filter((f) => f.endsWith(".ts")).map((f) => join("server", f)),
    "src/model.ts",
    "src/advisor.ts",
  ];
  const bad: string[] = [];
  for (const file of files)
    for (const m of readFileSync(file, "utf8").matchAll(
      /^\s*(?:import|export)\s[^;]*?from\s+"(\.{1,2}\/[^"]+)"/gms,
    ))
      if (!m[1].endsWith(".js") && !/^import type/.test(m[0].trim()))
        bad.push(`${file}: ${m[1]}`);
  assert.deepEqual(bad, []);
});
