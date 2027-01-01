import type { Metadata } from "next";

export function pageMetadata(url: string, title: string, description: string): Metadata {
  const image = {
    url: "/og/b5.jpg?v=dawn",
    type: "image/jpeg",
    width: 1200,
    height: 630,
    alt: "A pearl white Audi A4 on Flagstaff Road at dawn above Boulder, Colorado.",
  };
  const card = { title, description, images: [image] };
  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const base = process.env.SITE_URL || (productionHost ? `https://${productionHost}` : "http://localhost:3000");
  return {
    metadataBase: new URL(base),
    alternates: { canonical: url },
    title,
    description,
    openGraph: { ...card, type: "website", url },
    twitter: { ...card, card: "summary_large_image" },
  };
}
