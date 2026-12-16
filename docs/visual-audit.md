---
title: Visual Audit Suite
category: Testing
order: 2
description: How to run the Playwright-based visual audit that checks every route for accessibility, overflow, touch targets, and design quality
access: public
---

# Visual Audit Suite

A Playwright suite that visits every route in the app and checks accessibility, layout, touch targets, and optional LLM design review. It captures full-page screenshots and writes an HTML report.

## What it does

For every route in `frontend/e2e/audit/audit-routes.ts`, the suite:

1. Seeds a realistic demo dataset (users, events, communities, uploaded images) into the test backend
2. Navigates to the route with the right auth fixture (`anon`, `user`, `communityAdmin`, `rootAdmin`, or `scanner`)
3. Runs in two viewports: **desktop** (1440 x 900) and **mobile** (390 x 844)
4. Runs in **dark** and **light** themes, for four variants per route
5. Waits for loading skeletons to clear before running checks
6. Runs the check pipeline below
7. Takes a full-page screenshot
8. Optionally sends the screenshot to an LLM for design review
9. Writes a JSON report and a self-contained HTML report once all routes finish

## How to run

### One-shot (deterministic checks only, no LLM)

From the project root:

```bash
pnpm audit:visual
```

This sets `AUDIT_LLM_PROVIDER=skip` and runs the audit Playwright project cold, starting the backend and frontend. Expect it to take several minutes.

### One-shot with LLM design review

```bash
OPENROUTER_API_KEY=<your-key> pnpm audit:visual:llm
```

Or with the Claude provider:

```bash
ANTHROPIC_API_KEY=<your-key> AUDIT_LLM_PROVIDER=claude pnpm audit:visual:llm
```

Without a valid API key, the suite falls back to `skip` instead of failing.

### Iterative (faster when running repeatedly)

Start the servers once and keep them running:

```bash
pnpm test:e2e:serve
```

Then run the audit spec against the running servers without the 30s cold-start penalty:

```bash
pnpm test:e2e:run -- frontend/e2e/audit/audit.e2e-spec.ts
```

Run a single route label to focus on one page:

```bash
pnpm test:e2e:run -- frontend/e2e/audit/audit.e2e-spec.ts --grep "Event Management"
```

## Output locations

All paths are relative to `frontend/` (the Playwright working directory):

| Path                                       | Contents                                                          |
| ------------------------------------------ | ----------------------------------------------------------------- |
| `e2e/audit/screenshots/`                   | Full-page PNG screenshots, one per route x viewport x theme       |
| `e2e/audit/reports/audit-<timestamp>.html` | Self-contained HTML report with embedded screenshots and findings |
| `e2e/audit/reports/audit-<timestamp>.json` | Machine-readable JSON of the same data                            |

Open the HTML report in a browser:

```bash
open frontend/e2e/audit/reports/audit-*.html
```

## What checks run

Each check runs in order after the page loads and skeletons clear.

### axe-core (WCAG 2.1 AA)

Tags: `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`.

Violations map to `AuditFinding` severity by axe impact level (`critical`, `serious`, `moderate`, `minor`). Each finding includes the CSS selector of the first affected node and axe's remediation hint.

### Heading hierarchy

Checks that the page has at least one `<h1>` and that heading levels do not skip, such as going from `<h2>` directly to `<h4>`. Severity: `serious`.

### Touch target sizes (WCAG 2.2 SC 2.5.8)

Interactive elements (`button`, `a[href]`, `input`, `select`, `textarea`, `[role="button"]`, `[role="link"]`) are measured against two thresholds:

- **Primary CTA buttons** (purchase, checkout, log in, register, etc.): minimum 36 x 36 px, severity `critical`
- **All other interactive elements**: minimum 24 x 24 px, severity `serious` if below 16 px and `moderate` otherwise

Exceptions follow WCAG 2.5.8:

- Inline text links inside `<p>`, `<li>`, `<td>`, and similar prose elements are exempt
- Elements that pass the spacing exception (no neighbor target overlaps within 24 px) are exempt
- Visually hidden and `sr-only` elements are skipped

### Viewport overflow

Finds layout elements (`section`, `nav`, `header`, `div`, etc.) whose bounding box extends past the viewport width. This catches fixed-width children that cause horizontal scroll on mobile. Severity: `serious`.

Exclusions prevent noise:

- Elements with CSS `transform` or `translate` (off-screen drawers, slide-overs)
- Elements inside `overflow-x: auto/scroll` containers (intentional scroll regions)

### Text overflow

Finds `<p>`, `<h1>` through `<h6>`, `<span>`, `<a>`, `<li>`, `<td>`, `<th>`, `<label>`, and similar text elements where `scrollWidth > clientWidth`. Elements that already use `text-overflow: ellipsis` or `overflow: hidden` are skipped, along with elements inside a truncating ancestor. Severity: `moderate`.

### Broken images

`<img>` elements where `naturalWidth === 0` and `complete === true` (failed to load). Severity: `serious`.

### Missing alt text

`<img>` elements with no `alt` attribute at all, not even `alt=""`. Severity: `serious`.

### Empty buttons and links

`<button>` and `<a href>` elements with no accessible label: no text content, `aria-label`, `aria-labelledby`, or `title`. Severity: `serious`.

### Console errors

JavaScript errors logged to the browser console during page load appear in a separate collapsible section per route card. Common Convex WebSocket reconnect noise and Angular dev-mode warnings are filtered out.

### LLM design review (optional)

When an LLM provider is configured, the suite sends the full-page screenshot along with `PRODUCT.md` and `DESIGN.md` (the product and design specs impeccable reads). The model returns:

- An `overallScore` from 1 to 10
- A `summary` paragraph
- Per-finding objects with `severity`, `area`, `issue`, and `suggestion`

Findings are tagged `llm-design-review` in the report. The LLM score appears as a badge on each route card and averages into the summary header.

Provider configuration:

| Environment variable                      | Effect                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------- |
| `AUDIT_LLM_PROVIDER=openrouter` (default) | Uses Gemini via OpenRouter. Requires `OPENROUTER_API_KEY`.                    |
| `AUDIT_LLM_PROVIDER=claude`               | Uses `claude-sonnet-4-6` via the Anthropic SDK. Requires `ANTHROPIC_API_KEY`. |
| `AUDIT_LLM_PROVIDER=skip`                 | No LLM calls. Screenshots and deterministic checks only.                      |

## False positives

The audit produces a **high rate of false positives**. Do not file bugs or change code based only on audit output; verify each finding in a browser first.

Known false positive categories:

**axe color contrast.** axe flags semi-transparent backgrounds such as `bg-card/80` as contrast failures because it reads the alpha channel without compositing against the actual rendered background. Decorative borders and subtle overlays often trigger this. Confirm the finding with browser DevTools against the rendered colors before acting on it.

**Viewport overflow.** Drawers, sheet components, and other elements translated off-screen with `translate-x-full` are excluded, though edge cases like CSS custom properties or indirect ancestor transforms can slip through. Inspect the screenshot first. If the element is not visible on screen, it is a false positive.

**Touch targets.** Desktop-only hover targets (icon buttons that appear only on hover), floating action labels, and tiny decorative controls can get flagged. Check whether the element is reachable on touch before adding padding.

**LLM scoring.** Scores vary across runs with no code changes. A 6 on one run and an 8 on the next is normal variance. Do not use scores as pass/fail gates; treat the commentary as a starting point for manual review.

## Reading the HTML report

The report opens to a sticky header showing total routes audited, total findings, and counts by severity (`critical`, `serious`, `moderate`, `minor`). When LLM scoring ran, an average design score appears there too.

Below the header is a filter bar to narrow cards by:

- **Viewport:** desktop or mobile
- **Theme:** dark or light
- **Role:** `anon`, `user`, `communityAdmin`, `rootAdmin`, or `scanner`
- **Severity:** show only cards containing at least one finding of the selected level

Each route card shows:

- Route label, path, viewport, theme, and role badges
- A severity summary row (count of findings per level)
- A thumbnail screenshot (click to expand full-screen)
- A collapsible **Findings** section listing every check result with selector, message, and suggestion
- A collapsible **Console errors** section when errors were captured
- The LLM summary paragraph and score badge when LLM review was enabled

## Adding new routes

Edit `frontend/e2e/audit/audit-routes.ts` and add an entry to `AUDIT_ROUTES`.

Each route has this shape:

```typescript
{
  label: string;          // Human-readable label shown in the report
  path: string;           // URL path, may contain :param placeholders
  role: AuditRole;        // 'anon' | 'user' | 'communityAdmin' | 'rootAdmin' | 'scanner'
  readyLocator: string;   // Playwright locator waited on before checks run
  postNavAction?: PostNavAction;        // Optional tab click or other post-navigation setup
  seedRequirements?: string[];          // Seed data keys required to resolve :param paths
}
```

For routes with `:param` placeholders (such as `/events/:eventId`), list the required seed key in `seedRequirements` and add a matching `.replace()` call to `resolvePath()` in `audit.e2e-spec.ts`. `seedAllDemoData()` provides the seed IDs, keyed as `publishedEvent`, `communityAdminEvent`, and so on.

Pick a `readyLocator` that signals real content has loaded instead of the route shell. On pages with a loading skeleton, prefer a `data-testid` on a stat card or data element that only appears after the Convex subscription delivers data (for example, `[data-testid="purchase-count"]` on `Event Management`).
