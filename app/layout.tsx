import "@fontsource-variable/inter";
import "./foundation.css";
import "./style.css";
import type { ReactNode } from "react";
import project from '../project.json';
import AppHeader from '../components/app-header';
export const metadata = { title: project.name };
export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body><AppHeader />{children}</body></html>;
}
