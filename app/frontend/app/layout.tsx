import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Funnel & Systems-Change Diagnostics Workbench",
  description:
    "Distributed PySpark clickstream telemetry health, conformal baseline monitoring, BH-FDR changepoint screening, and root-cause attribution.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
