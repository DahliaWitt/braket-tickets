# Design System: Braket

## Overview

**Visual direction.** Berlin warehouse culture with warmth: raw concrete, low light, deep color, bold type, and high contrast. The app extends the event flyers with distressed textures, stage-lit depth, and dense print layouts instead of startup polish.

**Psychedelic influence.** Pull from 60s and 70s concert posters, liquid light shows, op-art, and modern psych-electronic graphics: organic warping, saturated color that reads like dye or projected light instead of digital gradients, heavy grain, chromatic aberration, and moiré interference. Test every effect with one question: does it look physical and analog, like oil-wheel light on a warehouse wall, or like a Photoshop filter? Cut anything that reads as a filter. This test overrules every motif list in this document.

**What the flyers actually do.** When in doubt, match the flyers directly:

- **Lowercase display event names.** Blackletter for recoherence, warped rounded sans for decoherence. Display faces rotate per event series; the app stays on Syne.
- **Heavy condensed uppercase artist names.** Separated by interpuncts
- **Lowercase monospace metadata.** Dates, times, locations, and taglines
- **Banded print layouts.** Full-width bands (white or cream against black), hairline rules, and table-like listing frames instead of card grids and drop shadows.
- **Sharp corners everywhere.** Flyers have no rounded corners.
- **Data as artwork.** The waterfall texture comes from real quantum experiment data, and the decoherence flyer uses a waveform plot. Treat scientific source material as real content, not filler texture.
- **Halftone, dither, and duotone photos.** Screen, dither, and duotone photography (like the December flyer's purple dither) instead of dropping in clean full-color photos.
- **Grain and dust.** Distressed paper, film grain, and speckle sit across the artwork.
- **Edge fringing stays in the artwork.** Thin chromatic rims around texture shapes and slight riso-style ink bleed belong in printed assets, never as CSS effects on UI controls.
- **Fixed app palette.** Individual flyers rotate accents (burnt orange one night, hot pink or violet the next, pure black and white the next). The app does not rotate. Keep the UI locked to the plum, violet, and amber palette and do not import one-off flyer accents.

**Imagery:**

- Photography first: real event photos, crowd shots, silhouettes, and blurred movement in low light. No stock photography, illustrations, or AI-generated images.
- Event flyers are the primary visual asset and set the brand's direction more than any UI component does. Check them when making visual calls.

**References.** Underground techno flyers, Berlin warehouse culture, avant-garde web design, zine culture, and print design.

### Character over cleanliness

The brand has grit. When a choice comes down to gig poster versus corporate dashboard, pick the poster. Distressed textures, tight tracking, monospace labels, and dense layouts carry the underground identity.

### Dark and light modes

Dark mode is where the brand hits hardest, and light mode still gets full attention. The plum, amber, and violet palette is tuned for full depth on dark surfaces and full saturation on light ones. Design dark first, then verify light before shipping.

## Colors

Exact token values live in `frontend/src/styles.css`.

- **Primary.** Deep plum and wine, pulled from the berry tones in event photography and flyer backgrounds.
- **Secondary.** Cooler violet, from the December flyer's duotone and the waterfall texture's cool rims.
- **Accent.** Burnt amber and orange, from the waterfall texture on the June flyer.
- **Dark mode background.** Warm near-black with a plum undertone, never cold or blue-shifted.
- **Light mode background.** Cool neutral white and gray, letting accent colors bring the warmth.
- **Rejected colors.** Neon pink, acid green, and electric violet read too screen-lit for the app. Flyers can run hot pink for a night; the UI cannot.
- **Color tokens.** Use semantic tokens only (`primary`, `secondary`, `accent`, `destructive`, `success`, `warning`, `info`, plus `-foreground` variants and `-text` variants where they exist). Never use raw Tailwind palette classes or hardcoded hex in templates. On self-tinted surfaces (`bg-accent/10`, `bg-destructive/10`, `bg-info/10`), use the AA-calibrated `-text` variants (`text-accent-text`, `text-destructive-text`, `text-info-text`, `text-secondary-text`). Never alpha-modify a calibrated text token like `text-warning/70` or dim text with `opacity-*`, because the tokens are calibrated with near-zero contrast headroom.

## Typography

- **Syne (display and headings).** Geometric with an off-kilter edge. Max weight is 800; `font-black` (900) does not exist for Syne.
- **Uncut Sans (body).** Neutral and readable so display and monospace carry the character. Keep its default capital Y, which looks like a tall lowercase y. Self-hosted in `frontend/src/fonts/`; the heaviest weight is 700.
- **Minimal Mono (labels, data, code).** Use Regular for text and Bold for emphasis. Both run at full size. Black supplies punctuation only.

### Monospace signature

Set mono labels, dates, statuses, table headers, and buttons in lowercase. Minimal Mono's character is in its lowercase; its capitals look thin next to Syne. Let Syne carry the capitals. Leave full sentences and text people typed in their own case.

Use `font-sans` for sentences and anything people wrote, like event descriptions. Signed-in home is the exception: its descriptions stay mono.

Use `font-mono` for short labels and data (−125 tracking, with a 0.2px optical stroke on Regular). The `. : · …` glyphs come from one weight heavier. Use `mono-label text-2xs` for small labels, which sets lowercase and slightly looser tracking (−100). Use `mono-label-tight` when space is tight (−125). Elsewhere, add the `lowercase` class.

## Layout

- **Spacing rhythm.** Use 16px (`gap-4`, `px-4`) as the primary unit and 24px (`gap-6`) between sections. Keep layouts denser than typical SaaS, closer to print, while staying readable.
- **Borders.** Use hairline print-style rules, frames, and full-width bands for structure, as on the decoherence flyer. Skip borders on every card in a grid; separate grid cells with gap and background tint.

## Elevation & Depth

**Backdrop blur.** Use `backdrop-blur-md` (12px) on static overlays such as modal backdrops and panels over textured backgrounds, and `backdrop-blur-sm` (4px) on scroll-attached elements like sticky headers. Frosted glass separates overlays from the waterfall texture. Remove blur on a specific element only if profiling finds a performance regression, never as a blanket rule.

## Shapes

**Border radius.** Stay between 0 and 4px. `--radius` (`0.25rem`, 4px) is the ceiling for cards, dialogs, empty states, and controls (decided 2026-07-11). Sharp `rounded-none` fits structural elements, and mixing 0px and 4px belongs to the print language. Do not add a `rounded-xl` container exception; uniform soft rounding makes the app look AI-generated.

## Components

- **ZardUI** component library with CVA variants (`zType`, `zSize`, `zShape`)
- **Tailwind CSS v4** with `@theme` blocks (CSS-centric, no JS config)
- **Lucide icons** via `z-icon` (71+ curated icons)
- **Transitions.** 200ms cubic-bezier for interactions, 400ms for entrances
- **Focus rings.** 2px solid primary with 2px offset and box-shadow halo. This is an accessibility affordance and the only allowed glow.

## Do's and Don'ts

### Decorative motifs

Verified against the flyers:

- Waterfall texture overlay at 30% opacity
- Chromatic aberration and color offset on display type (like the June flyer's "recoherence" layering)
- Analog noise and grain overlays (distressed paper, film grain, dust)
- Halftone, dither, and duotone treatment on photography
- Hairline rules, frames, and full-width bands for layout structure

### Rejected motifs

Do not reintroduce these:

- **Gradient text (`bg-clip-text`).** No flyer uses it. Display type stays flat color, with chromatic offset at most.
- **Multi-layered glows and neon box-shadows.** Flyer rims and ink bleed stay inside printed artwork, never as CSS box-shadows on buttons, charts, or cards. Get UI emphasis from weight, contrast, and borders.
- **Floating cards over blurred blobs.** Nothing floats on a flyer. Depth comes from texture layering instead of elevation shadows.
- **Pills and boxed labels.** Do not wrap a status, count, or category in a rounded or tinted box. Show status as colored text with `bra-status-badge`, next to the thing it describes; put counts beside their label; give anything clickable a real button or link so it never looks like a status. Boxes are fine for a person's discrete choices, such as multiple-choice vetting answers.

### Anti-references

Avoid:

- Generic startup SaaS (gradient hero sections, stock photos, 8px+ radius on everything)
- Eventbrite and corporate ticketing templates
- Overly polished editorial sites like Resident Advisor, too clean for this brand
- Uniform `rounded-xl` or `rounded-2xl` on containers
- Emoji used as UI icons
- Title Case with exclamation marks ("Welcome Back!")
- JetBrains Mono or Fira Code in UI contexts
- CSS glitch effects
- Stock component-library defaults
