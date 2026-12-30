import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Video Project",
  description: "Create a narrated video with Gemini, Google Text-to-Speech, and Higgsfield.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="th">
      <body>{children}</body>
    </html>
  );
}
