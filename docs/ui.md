# User interface

## Design path

- **Path:** existing design. Relay keeps its own stylesheet (`app/style.css`), green
  palette and layout. It is not on the Neander shadcn foundation and has no
  `.neander/foundation.json`, so the stock shadcn fallback does not apply.
- **Framework:** none. Relay is an IT service desk; no catalog framework is
  recorded, and adding one would be a migration.
- **Shared parts:** the copied `Button` and `Input` primitives in
  `components/ui/` are used on the setup and sign-in screens only.
- **Exceptions:** the sign-in, setup, password recovery and invitation screens
  share the Neander template sign-in frame (`components/auth-frame.tsx`): grey
  page, white card, black primary button. The rest of Relay keeps its green design.

Every change must keep the shared safeguards on all screens:

- axe WCAG 2 A/AA passes at 1440, 1280, 1024, 768 and 375px widths.
- On phones, every control can be tapped across a 44 by 44px area. The
  phone rule at the end of `app/style.css` extends hit areas without changing
  how controls look.
- No sideways scrolling, no text under 12px and no browser console errors.
- Labels and headings use sentence case. Use `sentenceLabel` from
  `lib/labels.ts` when a label comes from a stored key.

## Migration recommendation

Moving to stock shadcn/ui would mean replacing the green primary colour, the
large display page titles, the foundation's blue and Inter tokens and the custom
panels with the official neutral theme and components. Treat this as a separate migration that
needs an explicit decision. Do not mix the two styles screen by screen.

Known copy follow-ups: several lists and filters still show stored codes such as
`in_progress`, `it_manager` and `in_stock`, and the reports page shows group
IDs instead of names under workload by group.
