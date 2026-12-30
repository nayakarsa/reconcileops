---
version: "1.0"
name: ReconcileOps-Design-System
description: Calm, high-precision Operate-mode finance workbench built on cool slate surfaces (#F3F4F8), crisp hairlines (#E7E9EF), cobalt action accents (#3352E8), and tabular Geist typography.
mode: operate
colors:
  primary: "#3352E8"
  on-primary: "#FFFFFF"
  ink: "#14161F"
  body: "#454A5A"
  mute: "#646A7C"
  canvas: "#F3F4F8"
  canvas-soft: "#F7F8FB"
  hairline: "#E7E9EF"
  accent: "#3352E8"
  success: "#0B7355"
  warning: "#935200"
  error: "#BF321C"
typography:
  display:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    weights: [500, 600]
  body:
    fontFamily: "Geist, ui-sans-serif, system-ui, sans-serif"
    weights: [400, 500]
  mono:
    fontFamily: "Geist Mono, ui-monospace, monospace"
---

# ReconcileOps Design System

## 1. Visual Theme & Atmosphere
ReconcileOps is an **Operate-mode** financial control workbench for B2B finance analysts, reviewers, and auditors. The workspace prioritizes scanability, numerical precision, and clear separation between **proposed (pending review)** and **approved (tied-out)** financial state. Surfaces stay flat and quiet with crisp 1px hairlines rather than decorative shadows or marketing gradients.

## 2. Color Palette & Roles
| Token | Hex | Semantic Role |
|---|---|---|
| `canvas` | `#F3F4F8` | Outer app shell chrome (top bar & sidebar) |
| `white` | `#FFFFFF` | Primary inset workspace sheet and interactive cards |
| `subtle` | `#F7F8FB` | Table headers, secondary panels, hover fill |
| `sunken` | `#EDEFF4` | Segmented control tracks (`Production \| Sandbox`) |
| `ink` | `#14161F` | Primary headings, monetary figures, active labels |
| `body` | `#454A5A` | Standard body copy and table cells |
| `muted` | `#646A7C` | Secondary metadata, timestamps, helper copy |
| `line` / `line-strong` | `#E7E9EF` / `#CFD3DE` | 1px structural hairlines / interactive input borders |
| `accent` / `accent-hover` | `#3352E8` / `#2540C4` | Primary CTAs, active focus rings, proposed-state indicators |
| `good` / `good-soft` | `#0B7355` / `#E3F5EE` | Approved/tied-out state, compliant contract terms |
| `warn` / `warn-soft` | `#935200` / `#FDF2DD` | Sandbox mode, pending review, held items |
| `bad` / `bad-soft` | `#BF321C` / `#FDEDE9` | Unmatched variance, rejected/blocked items, errors |

## 3. Typography Rules
- **UI & Headings:** `Geist` (`--font-sans`). Page titles `28px` (`font-medium`, `tracking-[-0.025em]`, `text-wrap: balance`); section titles `15px–18px` (`font-medium`); body `14px`; metadata `12px–13px`.
- **Financial Figures & IDs:** Use `font-mono` (configured in `tailwind.config.ts` to render Geist with `font-feature-settings: "tnum"` so rupiah amounts align vertically in tables).
- **Code / JSON / Payloads:** `Geist Mono` (`--font-mono`) via `<pre>`, `<code>`, or `.font-code`.
- **Copy Discipline:** Single UI language (**plain English** across all screens; Indonesian tax/currency conventions `IDR` / `Rp`, `PPh 23`, `WIB` preserved). Loading states always use Unicode ellipsis `…` (never `...`).

## 4. Component Stylings
- **Buttons:** `h-9` (toolbar) or `h-10` (form submit), `rounded-lg`, explicit `transition-colors` (never `transition-all`), `focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-1`.
- **Inputs & Selects:** `h-9` or `h-10`, `rounded-lg border border-line-strong bg-white px-3 text-[13px]`, `focus-visible:outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20`. Always paired with `<label htmlFor>` or `aria-label`.
- **Modals & Drawers:** `overscroll-contain`, `role="dialog"`, `aria-modal="true"`, close on `Escape` and backdrop click.
- **Maker–Checker Visual Grammar:**
  - **Approved / Tied Out:** Solid hairline border + `good` status indicator.
  - **Proposed / Pending Review:** Dashed border (`border-dashed border-accent-line`) + subtle hatched bar (`.hatch`) signaling unapproved state.
  - **Held / Variance:** `2px` left status accent (`border-l-2 border-l-bad` or `border-l-warn`) for rapid table scanning without badge clutter.

## 5. Layout & Depth
- **Shell:** `h-dvh` flex shell with `56px` top bar, collapsible `232px` desktop sidebar (`64px` collapsed), and white inset content sheet (`lg:rounded-tl-2xl`, `max-w-[1280px]`).
- **Radius Hierarchy:** Outer workspace `16px` (`rounded-2xl`), cards/modals `16px` (`rounded-2xl`), controls/inputs/buttons `8px` (`rounded-lg`), badges `9999px` (`rounded-full`) or `6px` (`rounded-md`).
- **Elevation:** Flat hairlines for resting surfaces; `shadow-sm` only for active segmented pills; `shadow-lg`/`shadow-xl` reserved strictly for floating popovers, command palette, and modals.

## 6. Do's and Don'ts
- **Do** keep all filters, tabs, and search queries reflected in the URL where shareable (e.g., Analytics, Exceptions).
- **Do** guard `new Date()` / timezone-relative greetings behind `useEffect` to prevent React hydration mismatches.
- **Do** use `transition-colors` / `transition-opacity` / `transition-[width]` explicitly.
- **Don't** mix Indonesian and English copy on the same screen.
- **Don't** use `focus:outline-none` without a `focus-visible:ring-*` replacement.
- **Don't** use `transition-all`, decorative gradient washes, hover-lift cards, or ALL-CAPS tracked eyebrows above headings.
