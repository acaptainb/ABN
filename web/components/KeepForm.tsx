"use client";
import { useState, useTransition } from "react";

export type FormResult = { error?: string; ok?: string } | void;

/** A form that keeps what was typed when the save fails, and says why next to the button. */
export function KeepForm({ action, children, submit, className = "form", disabled = false, clear = false, second }: {
  action: (fd: FormData) => Promise<FormResult>; children: React.ReactNode; submit: string; className?: string; disabled?: boolean; clear?: boolean;
  /** Another answer next to the main button, e.g. "Not worth keeping". Ignores the fields. */
  second?: { label: string; action: () => Promise<void> };
}) {
  const [msg, setMsg] = useState<{ error?: string; ok?: string }>({});
  const [busy, start] = useTransition();
  return (
    <form className={className} onSubmit={(e) => {
      e.preventDefault();
      const form = e.currentTarget, fd = new FormData(form);
      start(async () => {
        const r = (await action(fd)) ?? {};
        setMsg(r);
        if (clear && !r.error) form.reset();
      });
    }}>
      <fieldset disabled={disabled || busy} style={{ display: "contents", border: 0 }}>{children}</fieldset>
      {!disabled && (
        <div className="full row">
          <button className="primary" disabled={busy}>{busy ? "Saving…" : submit}</button>
          {second && <button type="button" disabled={busy} onClick={() => start(second.action)}>{second.label}</button>}
          <span role="status" aria-live="polite">
            {msg.error ? <span className="neg small">{msg.error}</span> : msg.ok ? <span className="pos small">{msg.ok}</span> : null}
          </span>
        </div>
      )}
    </form>
  );
}
