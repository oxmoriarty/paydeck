# Brand and Design System


## Brand identity

**Product name:** Paydeck

Use Paydeck as the sole product name across the interface and public-facing materials. The brand should feel distinctive, confident, modern, and trustworthy without relying on generic crypto or payment clichés. Do not alter the approved palette to accommodate the name.

## Approved color palette

| Token | Hex | Usage |
|---|---|---|
| Background / Primary | `#09090B` | Main page background |
| Card / Surface | `#18181B` | Cards, panels, elevated surfaces |
| Primary Action | `#B6FF2E` | Primary CTA and important selected states |
| Primary Action Text | `#09090B` | Text/icons on cyber lime |
| Secondary Accent | `#38BDF8` | Secondary emphasis, links, informational states |
| Primary Text | `#FAFAFA` | Main text |
| Muted Text | `#A1A1AA` | Secondary labels and supporting text |

Do not use cyber lime everywhere. Reserve it for primary actions and meaningful selected states. Sky cyan is a secondary accent, not a competing primary CTA.

## Visual direction

- Sleek, clean, distinctive, high-quality financial product.
- Rich charcoal base with zinc surfaces.
- Strong typographic hierarchy and generous but disciplined spacing.
- Subtle borders and restrained elevation.
- Clear data density; avoid clutter.
- Product UI and landing page must share one visual language.
- No generic crypto dashboard aesthetic.
- No generic AI-generated layouts or decorative bento-card overload.
- Every visual element must serve a purpose.

## Typography

Choose a highly legible contemporary sans-serif family with strong numeric clarity. Define a consistent type scale for:
- display/hero,
- page title,
- section title,
- card title,
- body,
- label,
- helper text,
- numeric amounts.

Use tabular numerals for financial values where supported. Avoid excessive font weights and inconsistent sizing.

## Spacing and layout

Define spacing tokens on a consistent base scale. Use:
- clear page gutters,
- consistent card padding,
- deliberate section spacing,
- predictable form spacing,
- aligned amount and status columns.

Use a responsive grid system and avoid arbitrary per-screen spacing.

## Components

Define shared variants and states for:
- buttons,
- text inputs,
- password fields,
- username field,
- amount input,
- currency selector,
- token selector,
- wallet connect button,
- status badge,
- invoice card,
- payment row,
- quote breakdown,
- modal/dialog,
- toast/alert,
- QR display,
- stepper,
- navigation,
- data table,
- empty state,
- loading skeleton.

Lucide icons should be used consistently and only when they improve recognition. Avoid emoji as interface icons.

## UI copy rules

- Natural, direct, simple language.
- No unnecessary explanation or marketing filler.
- No robotic or generic AI phrasing.
- Avoid hyphens in user-facing UI copy.
- Use explicit financial terms; distinguish estimated from final amounts.
- Never say a payment is complete before backend verification.
- Do not imply custody or guaranteed token safety.
- Use consistent status terms: Processing, Paid, Underpaid, Failed, Expired, Requires review.

## Imagery and mockups

- Prefer original product UI mockups over stock images.
- Mockups must represent actual interface patterns and the approved design system.
- Use clean, high-resolution visual assets with a clear role.
- Do not use random coin imagery, generic blockchain illustrations, or decorative visuals that do not explain the product.
- Landing page imagery must remain legible on mobile and must not crowd the CTA.

## Motion

- Subtle and purposeful.
- Use motion for state changes, feedback, and navigation continuity.
- Respect reduced-motion settings.
- Avoid continuous decorative animation or excessive parallax.

## Design QA

Check:
- palette adherence,
- contrast,
- typography consistency,
- alignment and spacing,
- responsive layouts,
- keyboard focus,
- touch target size,
- all loading/empty/error/success/disabled states,
- natural copy,
- no fake data represented as real,
- no UI-only changes that break payment flows.
