# User interface

## Design path

- **Path:** Neander template family. Relay keeps its own stylesheet (`app/style.css`)
  and layout, styled with the shared family tokens in `app/foundation.css`: stock
  shadcn neutral colours (black `#171717` primary, `#f5f5f5` secondary, `#e5e5e5`
  borders, `#a3a3a3` focus ring), Inter (self-hosted via `@fontsource-variable/inter`),
  a 10px base radius, 36px buttons and inputs, 14px cards and 24px card padding.
  Relay's green appears only in its logo mark (`--brand-accent`).
- **Type scale:** page title 24/32 weight 600, section title 16/24 weight 600,
  body 14/20, small and metadata 12/16.
- **Header:** every signed-in screen shows the 56px app header
  (`components/app-header.tsx`) with the 28px mark and the name at 15px.
- **Framework:** none. Relay is an IT service desk; no catalog framework is
  recorded, and adding one would be a migration.
- **Shared parts:** the copied `Button` and `Input` primitives in
  `components/ui/` are used on the home, setup and sign-in screens.
- **Sign-in screens:** the sign-in, setup, password recovery and invitation screens
  share the Neander template sign-in frame (`components/auth-frame.tsx`): grey
  page, white card, black primary button.

Every change must keep the shared safeguards on all screens:

- axe WCAG 2 A/AA passes at 1440, 1280, 1024, 768 and 375px widths.
- On phones, every control can be tapped across a 44 by 44px area. The
  phone rule at the end of `app/style.css` extends hit areas without changing
  how controls look.
- No sideways scrolling, no text under 12px and no browser console errors.
- Labels and headings use sentence case. Use `sentenceLabel` from
  `lib/labels.ts` when a label comes from a stored key.

Known copy follow-ups: several lists and filters still show stored codes such as
`in_progress`, `it_manager` and `in_stock`, and the reports page shows group
IDs instead of names under workload by group.
