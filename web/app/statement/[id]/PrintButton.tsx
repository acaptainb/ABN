"use client";
export function PrintButton() {
  return <button onClick={() => window.print()} style={{ background: "#111", color: "#fff" }}>Print / Save as PDF</button>;
}
