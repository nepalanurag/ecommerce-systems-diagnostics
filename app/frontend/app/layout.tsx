import type { Metadata } from "next";
import "@fontsource-variable/plus-jakarta-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Funnel & Telemetry Diagnostics Workbench",
  description:
    "Distributed PySpark clickstream telemetry health, split-conformal baseline monitoring, Benjamini-Hochberg FDR screening, and root-cause attribution.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--text-ink)]">
        {children}
      </body>
    </html>
  );
}
