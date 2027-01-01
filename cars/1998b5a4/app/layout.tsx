import { Red_Hat_Text } from "next/font/google";
import "./globals.css";

const text = Red_Hat_Text({ variable: "--font-red-hat-text", subsets: ["latin"] });

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={text.variable}>
      <body>{children}</body>
    </html>
  );
}
