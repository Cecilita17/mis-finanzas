import type { ReactNode } from "react";

// Markdown mínimo y seguro: se construyen elementos React (nunca HTML crudo).
// Soporta negritas, cursivas, código en línea, encabezados, listas y tablas.

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|__[^_]+__|\*[^*\s][^*]*\*|`[^`]+`)/g;
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) out.push(text.slice(last, index));
    const token = match[0];
    const k = key + "-" + i++;
    if (token.startsWith("**") || token.startsWith("__"))
      out.push(<strong key={k}>{token.slice(2, -2)}</strong>);
    else if (token.startsWith("`"))
      out.push(<code key={k}>{token.slice(1, -1)}</code>);
    else out.push(<em key={k}>{token.slice(1, -1)}</em>);
    last = index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

export default function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let n = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = "b" + n++;
    if (!line.trim()) {
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push(
        <p className="md-heading" key={key}>
          {inline(heading[2], key)}
        </p>,
      );
      i++;
      continue;
    }
    if (
      /^\s*\|.*\|\s*$/.test(line) &&
      /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")
    ) {
      const head = cells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]))
        rows.push(cells(lines[i++]));
      blocks.push(
        <div className="md-table" key={key}>
          <table>
            <thead>
              <tr>
                {head.map((c, x) => (
                  <th key={x}>{inline(c, key + "h" + x)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, y) => (
                <tr key={y}>
                  {r.map((c, x) => (
                    <td key={x}>{inline(c, key + y + "-" + x)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/;
    if (bullet.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && bullet.test(lines[i]))
        items.push(lines[i++].replace(bullet, ""));
      const list = items.map((item, x) => (
        <li key={x}>{inline(item, key + x)}</li>
      ));
      blocks.push(
        ordered ? <ol key={key}>{list}</ol> : <ul key={key}>{list}</ul>,
      );
      continue;
    }
    const paragraph: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !bullet.test(lines[i]) &&
      !/^\s*\|.*\|\s*$/.test(lines[i])
    )
      paragraph.push(lines[i++]);
    blocks.push(
      <p key={key}>
        {paragraph.map((l, x) => (
          <span key={x}>
            {x > 0 && <br />}
            {inline(l, key + "-" + x)}
          </span>
        ))}
      </p>,
    );
  }
  return <div className="md">{blocks}</div>;
}
