"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { CopyToAbnDraft } from "@/lib/samsara";
import { copyExternalToAbn } from "./actions";

export function CopyToAbnButton({
  draft,
  kinds,
  plans,
  shops,
  truckFilter,
}: {
  draft: CopyToAbnDraft;
  kinds: [string, string][];
  plans: { id: number; truck_id: number; label: string }[];
  shops: { id: number; name: string }[];
  truckFilter: number | null;
}) {
  const [open, setOpen] = React.useState(false);
  const [done, setDone] = React.useState(draft.done);
  const [outOfService, setOutOfService] = React.useState(draft.outOfService);

  const matchedShop = React.useMemo(() => {
    if (!draft.shopName) return "";
    const lower = draft.shopName.toLowerCase();
    const hit = shops.find((s) => s.name.toLowerCase() === lower || s.name.toLowerCase().includes(lower));
    return hit ? String(hit.id) : "";
  }, [draft.shopName, shops]);

  const truckPlans = React.useMemo(
    () => plans.filter((p) => p.truck_id === draft.truckId),
    [plans, draft.truckId],
  );

  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Trigger asChild>
        <button type="button" className="small primary">
          Add to ABN
        </button>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/75" />
        <DialogPrimitive.Content
          aria-label="Add Samsara item to ABN maintenance"
          className="fixed left-1/2 top-1/2 z-50 w-[min(94vw,540px)] max-h-[90vh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4 text-[var(--text)] shadow-2xl focus:outline-none"
        >
          <div className="panel-head" style={{ marginBottom: 10 }}>
            <DialogPrimitive.Title asChild>
              <h2>Add to ABN · Truck #{draft.unitNo}</h2>
            </DialogPrimitive.Title>
            <DialogPrimitive.Close asChild>
              <button type="button" className="small" aria-label="Close">
                Close
              </button>
            </DialogPrimitive.Close>
          </div>
          <p className="small muted" style={{ margin: "0 0 12px" }}>
            Check the details before saving. Once added, this item stays linked so it cannot be copied twice, and its cost enters ABN&apos;s P&amp;L.
          </p>

          <form action={copyExternalToAbn} className="stack">
            <input type="hidden" name="external_id" value={draft.externalId} />
            {truckFilter != null && <input type="hidden" name="truck_filter" value={truckFilter} />}

            <div className="field">
              <label htmlFor={`copy-title-${draft.externalId}`}>Work</label>
              <input
                id={`copy-title-${draft.externalId}`}
                name="title"
                defaultValue={draft.title}
                required
              />
            </div>

            <div className="grid g2">
              <div className="field">
                <label htmlFor={`copy-kind-${draft.externalId}`}>Kind</label>
                <select id={`copy-kind-${draft.externalId}`} name="kind" defaultValue={draft.kind}>
                  <option value="repair">Repair</option>
                  <option value="breakdown">Breakdown</option>
                  {kinds.map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`copy-plan-${draft.externalId}`}>Schedule it completes</label>
                <select id={`copy-plan-${draft.externalId}`} name="plan_id" defaultValue="">
                  <option value="">No schedule</option>
                  {truckPlans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid g2">
              <div className="field">
                <label htmlFor={`copy-opened-${draft.externalId}`}>Opened on</label>
                <input
                  id={`copy-opened-${draft.externalId}`}
                  type="date"
                  name="opened_on"
                  defaultValue={draft.openedOn}
                />
              </div>
              <div className="field">
                <label htmlFor={`copy-odo-${draft.externalId}`}>Odometer</label>
                <input
                  id={`copy-odo-${draft.externalId}`}
                  name="odometer"
                  defaultValue={draft.odometer}
                  placeholder="Miles"
                />
              </div>
            </div>

            <div className="grid g2">
              <div className="field">
                <label htmlFor={`copy-shop-${draft.externalId}`}>ABN Shop</label>
                <select id={`copy-shop-${draft.externalId}`} name="shop_id" defaultValue={matchedShop}>
                  <option value="">Shop…</option>
                  {shops.map((sh) => (
                    <option key={sh.id} value={sh.id}>
                      {sh.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor={`copy-cost-${draft.externalId}`}>Cost $</label>
                <input
                  id={`copy-cost-${draft.externalId}`}
                  name="cost"
                  defaultValue={draft.costDollars}
                  placeholder="0.00"
                />
              </div>
            </div>

            <label className="check small">
              <input
                type="checkbox"
                name="out_of_service"
                checked={outOfService}
                disabled={done}
                onChange={(e) => setOutOfService(e.target.checked)}
              />
              Truck is in the shop (can&apos;t be dispatched until done)
            </label>

            <label className="check small">
              <input
                type="checkbox"
                name="done"
                checked={done}
                onChange={(e) => {
                  setDone(e.target.checked);
                  if (e.target.checked) setOutOfService(false);
                }}
              />
              Already finished (record only)
            </label>

            {done && (
              <div className="field">
                <label htmlFor={`copy-closed-${draft.externalId}`}>Finished on</label>
                <input
                  id={`copy-closed-${draft.externalId}`}
                  type="date"
                  name="closed_on"
                  defaultValue={draft.closedOn || draft.openedOn}
                />
              </div>
            )}

            <div className="field">
              <label htmlFor={`copy-notes-${draft.externalId}`}>Notes</label>
              <textarea
                id={`copy-notes-${draft.externalId}`}
                name="notes"
                defaultValue={draft.notes}
                rows={3}
              />
            </div>

            <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
              <DialogPrimitive.Close asChild>
                <button type="button">Cancel</button>
              </DialogPrimitive.Close>
              <button type="submit" className="primary">
                Save to ABN
              </button>
            </div>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
