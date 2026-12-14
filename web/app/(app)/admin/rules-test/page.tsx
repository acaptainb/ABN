import Link from "next/link";
import { db, requireUser } from "@/lib/auth";
import { PageHeader } from "@/components/PageHeader";

export const metadata = { title: "Test a rule" };

export default async function RulesTest(props: PageProps<"/admin/rules-test">) {
  await requireUser("finance.view");
  const sp = await props.searchParams;
  const text = typeof sp.d === "string" ? sp.d : "";
  const matches = text ? await db((q) => q<{ rule_id: number; pattern: string; match_field: string; category: string; priority: number }>("select * from app.test_rule($1, $1)", [text]), "finance.view") : [];
  return (
    <>
      <PageHeader title="Test a rule" showFilters={false} />
      <p className="muted" style={{ marginTop: -8 }}><Link href="/admin">Admin</Link> / Paste a bank description to see which rule would categorize it.</p>
      <div className="panel">
        <form className="row"><input name="d" defaultValue={text} placeholder="e.g. PREPASS TOLL 1234 KS" style={{ flex: 1 }} /><button className="primary">Test</button></form>
        {text && (matches.length === 0 ? <p className="mt neg">No rule matches — this would land in the uncategorized queue.</p> : (
          <table className="mt"><thead><tr><th /><th>Pattern</th><th>On</th><th>Category</th><th className="num">Priority</th></tr></thead>
            <tbody>{matches.map((m, i) => <tr key={m.rule_id}><td>{i === 0 ? <span className="badge ok">wins</span> : <span className="faint small">also matches</span>}</td><td><Link href={`/admin/rules/${m.rule_id}`}>{m.pattern}</Link></td><td className="muted">{m.match_field}</td><td>{m.category}</td><td className="num">{m.priority}</td></tr>)}</tbody></table>
        ))}
      </div>
    </>
  );
}
