"use client"

import { useEffect, useRef, type ComponentProps, type FormEvent, type ReactNode } from "react"
import { accountFooter } from "./shell"
import { AuthFrame, AuthMessage } from "./auth"
import { Button } from "../../components/ui/button"

// Every account step after the sign-in page: creating an account, a password reset,
// an invitation and first setup. Copy unchanged; pages supply words and fields only.
export function AccountPage({ title, description, submit, busy = false, error, notice, onSubmit, action, options, children }: {
  title: string; description: string; submit?: string; busy?: boolean; error?: string; notice?: string
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void; action?: string; options?: ReactNode; children?: ReactNode
}) {
  const page = useRef<HTMLDivElement>(null)
  useEffect(() => { page.current?.querySelector("h1")?.focus() }, [title])
  const messages = <>
    {error && <AuthMessage>{error}</AuthMessage>}
    {notice && <AuthMessage kind="notice">{notice}</AuthMessage>}
  </>
  return (
    <div ref={page} style={{ display: "contents" }}>
      <AuthFrame title={title} description={description} options={options} footer={accountFooter}>
        {submit ? <form data-auth-form="" method="post" action={action} onSubmit={onSubmit}>
          {children}
          {messages}
          <Button type="submit" disabled={busy} aria-busy={busy}>{busy ? "Please wait…" : submit}</Button>
        </form> : (error || notice) && messages}
      </AuthFrame>
    </div>
  )
}

export function AccountField({ label, id, children, ...input }: ComponentProps<"input"> & { label: string; id: string }) {
  return (
    <div data-auth-field="">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={id} required {...input} />
      {children}
    </div>
  )
}

const emailKey = "account-email"
/** Keeps the address while somebody goes to their inbox. Call it with nothing once they are in. */
export function rememberEmail(address = "") {
  try { if (address) localStorage.setItem(emailKey, address); else localStorage.removeItem(emailKey) } catch { /* Storage can be blocked. */ }
}

/** With `remembered`, a link opened in the same browser already knows the address. */
export function EmailField({ remembered, ...input }: Omit<ComponentProps<"input">, "type"> & { remembered?: boolean }) {
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (!remembered || !field.current || field.current.value) return
    try { field.current.value = localStorage.getItem(emailKey) ?? "" } catch { /* Storage can be blocked. */ }
  }, [remembered])
  return <AccountField ref={field} label="Email address" id="email" type="email" autoComplete="email" maxLength={254} {...input} />
}
