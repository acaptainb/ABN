"use client";
import { useActionState } from "react";
import type { FormState } from "./actions";

export function AuthForm({
  action,
  fields,
  submit,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  fields: { name: string; label: string; type?: string; autoComplete?: string; inputMode?: "numeric" }[];
  submit: string;
}) {
  const [state, run, pending] = useActionState(action, undefined);
  return (
    <form action={run} className="stack">
      {state?.error && <div className="error">{state.error}</div>}
      {fields.map((f) => (
        <div className="field" key={f.name}>
          <label htmlFor={f.name}>{f.label}</label>
          <input id={f.name} name={f.name} type={f.type ?? "text"} autoComplete={f.autoComplete} inputMode={f.inputMode} required />
        </div>
      ))}
      <button className="primary" disabled={pending}>{pending ? "…" : submit}</button>
    </form>
  );
}
