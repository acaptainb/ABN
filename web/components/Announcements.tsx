import type { Q } from "@/lib/db";
import { confirmAnnouncement } from "@/app/(app)/announcements/actions";
import { dateTime } from "@/lib/format";

export type Announcement = { id: number; title: string; body: string; needs_confirm: boolean; sent_at: Date; sent_by: string | null; confirmed_at: Date | null };
export const myAnnouncements = (q: Q) => q<Announcement>("select id, title, body, needs_confirm, sent_at, sent_by, confirmed_at from app.my_announcements()");

/** What the office told me. Anything waiting for "I read it" comes first. */
export function AnnouncementList({ items, tz }: { items: Announcement[]; tz?: string }) {
  const waiting = (a: Announcement) => a.needs_confirm && !a.confirmed_at;
  return (
    <div className="stack" style={{ gap: 10 }}>
      {[...items.filter(waiting), ...items.filter((a) => !waiting(a))].map((a) => (
        <article key={a.id} className={`portal-stop ${waiting(a) ? "next" : ""}`}>
          <b>{a.title}</b>
          <div className="small faint">{a.sent_by ?? "Office"} · {dateTime(a.sent_at, tz)}</div>
          <p style={{ whiteSpace: "pre-wrap", margin: "6px 0 0", overflowWrap: "anywhere" }}>{a.body}</p>
          {waiting(a) ? <form action={confirmAnnouncement.bind(null, a.id)} className="mt"><button className="primary">I read it</button></form>
            : a.confirmed_at && <div className="small pos" style={{ marginTop: 6 }}>You confirmed this {dateTime(a.confirmed_at, tz)}</div>}
        </article>))}
    </div>
  );
}
