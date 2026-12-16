import "@fontsource-variable/inter";
import "./foundation.css";
import "./style.css";
import "./family-controls.css";
import type { ReactNode } from "react";
import project from '../project.json';
import { sessionToken } from '../lib/auth/http';
import { getSession } from '../lib/auth/service';
import AppHeader from '../components/app-header';
export const metadata = { title: project.name };
export default async function Layout({ children }: { children: ReactNode }) {
  const current = await getSession(await sessionToken());
  return <html lang="en"><body><AppHeader name={current?.publicUser.name} email={current?.publicUser.email} role={current?.publicUser.role}>{children}</AppHeader></body></html>;
}
