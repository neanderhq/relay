"use client"

import { useState, type ComponentProps, type FormEvent, type ReactNode } from "react"
import { Eye, EyeOff } from "./glyphs"
import { AuthBrand, accountFooter } from "./shell"
import { Button } from "../../components/ui/button"
import "./auth.css"

// One frame for every signed-out account screen. Products change the words and
// the options, never the layout. Render it at the protected route's entry point.
export function AuthFrame({ title, description, options, footer, children }: {
  title: string; description: string; options?: ReactNode; footer: ReactNode; children: ReactNode
}) {
  return (
    <main data-auth-page="" id="content">
      <div data-auth-column="">
        <AuthBrand />
        <section data-auth-card="">
          <header data-auth-heading="">
            <h1 tabIndex={-1}>{title}</h1>
            <p>{description}</p>
          </header>
          {children}
          {options && <div data-auth-options="">{options}</div>}
        </section>
        <p data-auth-footer="">{footer}</p>
      </div>
    </main>
  )
}

// Use for every password on an account screen: sign in, registration, invitation and reset.
// It starts hidden on each visit and keeps the typed value when it switches.
export function PasswordField({ label = "Password", id = "password", children, ...input }: Omit<ComponentProps<"input">, "type"> & { label?: string }) {
  const [shown, setShown] = useState(false)
  const Icon = shown ? EyeOff : Eye
  return (
    <div data-auth-field="">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} required {...input} type={shown ? "text" : "password"} autoCapitalize="none" spellCheck={false} />
      <button type="button" data-auth-reveal="" aria-controls={id} aria-label={shown ? "Hide password" : "Show password"} onClick={() => setShown(!shown)}><Icon aria-hidden /></button>
      {children}
    </div>
  )
}

/** One plain sentence. When it names the right address of the app, that address is a link to the same page there. */
export function AuthMessage({ kind = "error", children, ...props }: Omit<ComponentProps<"p">, "children"> & { kind?: "error" | "notice"; children: string }) {
  const [before, address, after] = children.split(/(https?:\/\/\S*[^\s.,])/)
  return (
    <p data-auth-message={kind} role={kind === "error" ? "alert" : "status"} {...props}>
      {before}{address && <a href={address + window.location.pathname + window.location.search}>{address}</a>}{after}
    </p>
  )
}

type LoginProps = {
  busy: boolean; error?: string; notice?: string; options?: ReactNode; workspace?: boolean
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  recover: string | (() => void); email?: string; onEmail?: (value: string) => void
  action?: string; ready?: boolean; minLength?: number; maxLength?: number
}

export function SignInPage({busy, error, notice, options, workspace, onSubmit, recover,
  email, onEmail, action, ready = true, minLength, maxLength = 128}: LoginProps) {
  return <AuthFrame title="Welcome back" description="Sign in to your workspace." footer={accountFooter} options={options}>
    <form data-auth-form="" method="post" action={action} onSubmit={onSubmit}>
      {workspace && <div data-auth-field="">
        <label htmlFor="company">Workspace ID</label>
        <input id="company" name="company" autoComplete="organization" required />
      </div>}
      <div data-auth-field="">
        <label htmlFor="email">Email address</label>
        <input id="email" name="email" type="email" autoComplete="username" required maxLength={254}
          {...(onEmail ? {value: email, onChange: (e) => onEmail(e.target.value)} : {defaultValue: email})} />
      </div>
      <PasswordField autoComplete="current-password" minLength={minLength} maxLength={maxLength}>
        {typeof recover === "string" ? <a data-auth-link="" href={recover}>Forgot password?</a>
          : <button data-auth-link="" type="button" disabled={busy} onClick={recover}>Forgot password?</button>}
      </PasswordField>
      {error && <AuthMessage className="authError">{error}</AuthMessage>}
      {notice && <AuthMessage kind="notice">{notice}</AuthMessage>}
      <Button type="submit" disabled={busy || !ready} aria-busy={busy}>{busy ? "Signing in…" : "Sign in"}</Button>
    </form>
  </AuthFrame>
}
