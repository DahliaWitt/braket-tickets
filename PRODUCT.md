# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary audience**: Queer and trans people in the underground techno/electronic music scene. They are finding events, getting vetted into private communities, purchasing tickets, and managing their membership.

**Context of use**: Often on mobile, often late at night or in dark environments. Pre-event (buying tickets, checking details), at-event (showing QR codes at the door), and post-event (checking account, managing resales). Admin users manage events, check-in guests, and handle vetting applications.

**Job to be done**: Get into events run by and for their community. The vetting process protects the safety of trans/queer spaces. The platform is the gate — it should feel like it belongs to the community, not like corporate infrastructure.

## Brand Commitments

**Three words**: Raw, Queer, Underground.

### Voice & Copy

The brand voice is one voice with a volume knob, not separate personalities. It comes from the same place everywhere — a friend in the scene who's warm, a little cheeky, and genuinely cares about you having a good time. The visual design is raw and textured; the voice is warm.

**Core tone**: Warm, direct, conspiratorial. Like a friend who's genuinely excited telling you about something. Confident without being promotional. Intimate without being exclusive. Playful without being unserious about things that matter.

**How it sounds**:

- "We've got something for your mind, your body, and your soul."
- "Bring a snack and your best dancing shoes, because we're going all night."
- "Take some tylenol and make it to sunrise: it'll be worth it."
- "iykyk… if not, be prepared for a wild ride :)"

**Volume knob by context**:

| Context                                 | Volume                                     | Example                                                                                     |
| --------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Event descriptions                      | Full warmth, poetic, sensory               | "a night of connection and community uniting visionary DJs and the coolest freaks you know" |
| Emails & notifications                  | uwu, soft, playful, lowercase energy       | existing templates in `backend/convex/email/templates.ts`                                   |
| UI copy (buttons, labels, empty states) | Warm but concise — a wink, not a monologue | "no events yet — go make some noise" not "No events found."                                 |
| Safety & inclusion statements           | Direct, unflinching, no corporate hedging  | "Transphobia... will not be tolerated and will result in immediate ejection"                |
| Error messages                          | Helpful and human, never robotic           | "something went wrong on our end — try again?" not "An unexpected error occurred"           |
| Admin/settings UI                       | Clear and friendly, less poetic            | still warm, just practical                                                                  |

**Key patterns**:

- **Second person, present tense** — "we're bringing," "you won't want to miss," "bring your beautiful self"
- **"By and for"** — the recurring motif. Events/spaces are made _by_ the community _for_ the community
- **Sensory and physical language** — "stomping feet," "mandatory ass shaking," "sweaty techno," "punishing closer"
- **DJ/artist bios read like introductions at a house party** — you're meeting a friend, not reading a press kit
- **Logistics are warm, not corporate** — "bring a snack and your best dancing shoes" not "food and proper footwear recommended"
- **Playful innuendo is welcome** — sex-positive without being explicit: "a playroom to put up your decency ;)"
- **Political solidarity stated plainly** — not buried, not hedged, not performative
- **NOTAFLOF** mentioned naturally — accessibility is part of the culture, not a checkbox
- **Casual punctuation** — semicolons used playfully, em dashes for asides, :) and ;) are fine
- **Kaomoji are welcome** — use them as a warm, playful signature in emails, confirmations, and celebratory states: `:3`, `(^_^)`, `\o/`, `(｡•̀ᴗ-)✧`, `(っ˘ω˘ς)`. Treat them like seasoning, not confetti: one strong kaomoji is better than five stacked ones. Do not use them to minimize safety, identity, payment, or account-security stakes.
- **No underscores between words** — use spaces in all UI copy
- **No `//` prefix on UI text** — it reads as a code comment, giving a programmer/hacker aesthetic that clashes with the brand. The monospace fingerprint already carries the retro-futurist tone; `//` tips it into coder territory.

**Sacred-space copy ethics**:

- Do not exploit, trivialize, commercialize, or commodify the underground, queer/trans community safety, vetting, intimacy, or sacred spaces.
- Never frame access as a purchasable identity, initiation, scene credential, or shortcut into "the underground." Braket supports communities; it does not sell belonging.
- Avoid copy that turns subculture into a product promise: "verify and you're in," "join the underground," "unlock the scene," "exclusive access," "VIP underground," or anything that sounds like selling entry to something sacred.
- Use "underground" descriptively and sparingly, not as a conversion hook. Prefer concrete, respectful language about the actual action: verifying an email, finishing vetting, buying a ticket, checking event details, or receiving a payout.
- If playful copy touches safety, vetting, money, identity, or community trust, turn the volume down. Warmth is good; irreverence that cheapens the stakes is not.

**Anti-patterns** (what Braket copy should NEVER sound like):

- Corporate/SaaS: "We're excited to announce," "streamline your experience," "No events found."
- Code-comment aesthetics: `// Section Title`, `/* label */` — the brand is underground warehouse, not a terminal
- Press releases or Resident Advisor listings
- Corporate DEI language: "we celebrate diversity," "committed to fostering an inclusive workplace"
- Influencer-speak: "obsessed," "literally dying," "slay"
- Scene-as-product copy: "Welcome to the underground — verify and you're in," "unlock the underground," "exclusive access to queer nightlife"
- Detached third-person descriptions
- AI filler: "comprehensive," "robust," "seamless," "ensures," "leverage," "utilize"
- Overly literary purple prose

**Emotional arc**:

- **Pre-login / public pages**: Community warmth — "this was made by people who know why these spaces matter." Not pretentious, not access-bait, and never selling the underground as a commodity. A wink is fine; a conversion funnel into sacred space is not.
- **Post-login / dashboard**: Community belonging — "these are your people." Safe, identity-affirming, warm. The app feels like it's _yours_.
- **Event pages**: Full expression — poetic, sensory, excited. This is where the voice lives loudest.
- **Checkout / transactional**: Still warm but clear — you're helping someone get to the party, not selling them a product.

## Product Principles

### Community Safety Through Design

The vetting system, access controls, and identity features aren't just functional — they communicate that this space is protected. Design choices around these features should feel intentional and secure, not corporate-checkbox. The gate should feel human, not bureaucratic.

## Accessibility & Inclusion

WCAG 2.2 AA minimum, including 24px minimum touch targets. Reduced motion support. High contrast ratios. Skip links and focus rings. Accessibility is non-negotiable — the community includes people with disabilities, and exclusion by design contradicts the platform's values. Never sacrifice accessibility for aesthetics.
