import type { Metadata } from "next";
import { NavShell } from "../components/NavShell";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mudu — Mode-Isolated Traffic, Testing & Ad Platform",
  description: "Clean-room platform separating Synthetic telemetry, Authorized testing, and Publisher Ad delivery.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <NavShell>{children}</NavShell>
      </body>
    </html>
  );
}
