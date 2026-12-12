import { Suspense } from "react";
import { Filters } from "./Filters";
import { MenuButton } from "./Sidebar";

export function PageHeader({
  title, entities, showFilters = true, showMonth = true, children,
}: {
  title: string;
  entities?: { id: number; short_name: string }[];
  showFilters?: boolean;
  showMonth?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="topbar">
      <MenuButton />
      <h1>{title}</h1>
      {children}
      {showFilters && entities && (
        <Suspense><Filters entities={entities} showMonth={showMonth} /></Suspense>
      )}
    </div>
  );
}
