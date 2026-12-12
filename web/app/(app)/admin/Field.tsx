import type { Field } from "@/lib/admin-config";
import { moneyExact } from "@/lib/format";

export function fieldDisplay(f: Field, row: Record<string, unknown>): React.ReactNode {
  const v = row[f.name];
  if (f.type === "ref") return (row[`${f.name}__label`] as string) ?? <span className="faint">—</span>;
  if (v == null || v === "") return <span className="faint">—</span>;
  switch (f.type) {
    case "bool": return v ? "Yes" : <span className="faint">No</span>;
    case "money": return moneyExact(Number(v));
    case "percent": return `${Number(v)}%`;
    case "tags": return (v as string[]).join(", ") || <span className="faint">—</span>;
    case "json": return <span className="mono">{JSON.stringify(v)}</span>;
    case "perms": return `${(v as string[]).length} permissions`;
    case "select": return f.options?.find((o) => o.value === v)?.label ?? String(v);
    case "date": return String(v).slice(0, 10);
    default: return v instanceof Date ? v.toLocaleString() : String(v);
  }
}

function initial(f: Field, row: Record<string, unknown> | null, prefill: Record<string, string>): string {
  if (prefill[f.name] != null) return prefill[f.name];
  const v = row?.[f.name];
  if (v == null) return row ? "" : f.default ?? "";
  switch (f.type) {
    case "money": return (Number(v) / 100).toFixed(2);
    case "tags": return (v as string[]).join(", ");
    case "json": return JSON.stringify(v);
    case "date": return String(v).slice(0, 10);
    default: return String(v);
  }
}

export function FieldInput({
  f, row, prefill, options, disabled,
}: {
  f: Field; row: Record<string, unknown> | null; prefill: Record<string, string>;
  options?: { id: number | string; label: string; group?: string }[]; disabled?: boolean;
}) {
  const val = initial(f, row, prefill);
  const isEdit = row != null;
  const locked = disabled || (isEdit && f.createOnly);
  const common = { id: f.name, name: f.name, disabled: locked, required: f.required && f.type !== "bool" && !locked };
  let input: React.ReactNode;
  switch (f.type) {
    case "perms": {
      const held = new Set((row?.[f.name] as string[] | undefined) ?? []);
      const isOwner = Boolean(row?.is_owner);
      const groups = new Map<string, { id: string; label: string }[]>();
      for (const o of options ?? []) groups.set(o.group ?? "", [...(groups.get(o.group ?? "") ?? []), { id: String(o.id), label: o.label }]);
      input = isOwner ? <p className="muted">The owner role always has every permission.</p> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Area</th>{["view", "create", "edit", "approve", "manage"].map((a) => <th key={a} className="num">{a}</th>)}</tr></thead>
          <tbody>{[...groups].map(([g, items]) => (
            <tr key={g}><td>{g}</td>{items.map((it) => (
              <td key={it.id} className="num"><input type="checkbox" name={f.name} value={it.id} defaultChecked={held.has(it.id)} disabled={locked} aria-label={`${g} ${it.label}`} /></td>
            ))}</tr>))}</tbody>
        </table></div>
      );
      break;
    }
    case "bool":
      input = (
        <label className="check"><input type="checkbox" {...common} defaultChecked={row ? Boolean(row[f.name]) : f.default === "true"} /> {f.label}</label>
      );
      break;
    case "textarea": input = <textarea {...common} defaultValue={val} />; break;
    case "select":
      input = (
        <select {...common} defaultValue={val}>
          {!f.required && <option value="">—</option>}
          {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
      break;
    case "ref":
      input = (
        <select {...common} defaultValue={val}>
          <option value="">{f.required ? "Choose…" : "—"}</option>
          {(options ?? []).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      );
      break;
    case "date": input = <input type="date" {...common} defaultValue={val} />; break;
    case "number": input = <input type="number" step="any" {...common} defaultValue={val} />; break;
    case "percent": input = <input type="number" step="0.01" min="0" max="100" {...common} defaultValue={val} />; break;
    case "money": input = <input inputMode="decimal" placeholder="0.00" {...common} defaultValue={val} />; break;
    case "password": input = <input type="password" autoComplete="new-password" {...common} required={!isEdit} />; break;
    case "json": input = <input className="mono" {...common} defaultValue={val} />; break;
    default: input = <input {...common} defaultValue={val} />;
  }
  return (
    <div className={`field${f.full || f.type === "textarea" ? " full" : ""}`}>
      {f.type !== "bool" && <label htmlFor={f.name}>{f.label}{f.required ? " *" : ""}</label>}
      {input}
      {f.hint && <span className="hint">{f.hint}</span>}
    </div>
  );
}
