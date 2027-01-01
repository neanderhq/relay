import "@fontsource-variable/inter";
import "./foundation.css";
import "./style.css";
import "./family-controls.css";
import type { ReactNode } from "react";
import project from '../project.json';
import { sessionToken } from '../lib/auth/http';
import { getSession } from '../lib/auth/service';
import { setupIsOpen } from '../lib/auth/setup';
import AppHeader from '../components/app-header';
import "./house/motion.css";
import "./house/standard.css";
import "./house/bridge.css";
import { themeScript } from "./house/theme";
import { PageIdentity } from "./house/page-identity";
export const metadata = { icons: { icon: [{ url: "/product-mark.svg?v=faca301b62ce", sizes: "any", type: "image/svg+xml" }, { url: "/product-mark-16.png?v=faca301b62ce", sizes: "16x16", type: "image/png" }, { url: "/product-mark-32.png?v=faca301b62ce", sizes: "32x32", type: "image/png" }, { url: "/product-mark-48.png?v=faca301b62ce", sizes: "48x48", type: "image/png" }], apple: [{ url: "/product-mark-180.png?v=faca301b62ce", sizes: "180x180", type: "image/png" }] }, title: project.name };
export default async function Layout({ children }: { children: ReactNode }) {
  const current = await getSession(await sessionToken());
  const setupOpen = !current && await setupIsOpen().catch(() => false);
  return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head><body><PageIdentity product="Neander IT Service Desk" /><AppHeader id={current?.publicUser.id} name={current?.publicUser.name} email={current?.publicUser.email} role={current?.publicUser.role} setupOpen={setupOpen}>{children}</AppHeader></body></html>;
}
