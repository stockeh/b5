import type { Viewport } from "next";
import { Red_Hat_Mono, Red_Hat_Text } from "next/font/google";
import "./globals.css";

const text = Red_Hat_Text({ subsets: ["latin"], variable: "--font-red-hat-text" });
const mono = Red_Hat_Mono({ subsets: ["latin"], variable: "--font-red-hat-mono" });

export const viewport: Viewport = { viewportFit: "cover", themeColor: "#252820" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${text.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
