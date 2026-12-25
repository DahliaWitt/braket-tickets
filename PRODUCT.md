# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary audience.** People in the underground techno and electronic music scene who find events, get vetted into private communities, buy tickets, and manage their membership.

**Context of use.** Mostly mobile, often late at night or in dark rooms. Before an event they buy tickets and check details; at the door they pull up QR codes; afterward they check their account or resell tickets. Admin users manage events, check in guests, and review vetting applications.

**Job to be done.** Get into events run by and for their community. The vetting process protects the safety of underground queer spaces, so it should feel like it belongs to the community instead of corporate infrastructure.

## Voice & Copy

One voice with a volume knob. Write like a friend in the scene who is warm, a little cheeky, and wants you to have a good time. The visuals are raw and textured; the voice stays warm.

**Core tone.** Warm, direct, and conspiratorial, like a friend excited to tell you about a party. Confident but never promotional, intimate but never exclusive, and playful while taking safety and community care seriously.

**How it sounds:**

- "We've got something for your mind, your body, and your soul."
- "Bring a snack and your best dancing shoes, because we're going all night."
- "Take some tylenol and make it to sunrise."
- "iykyk... if not, be prepared for a wild ride :)"

**Volume knob by context:**

| Context                                 | Volume                                    | Example                                                                                     |
| --------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| Event descriptions                      | Full warmth, poetic, sensory              | "a night of connection and community uniting visionary DJs and the coolest freaks you know" |
| Emails and notifications                | uwu, soft, playful, lowercase energy      | existing templates in `backend/convex/email/templates.ts`                                   |
| UI copy (buttons, labels, empty states) | Warm and concise, a light wink            | "no events yet. go make some noise" instead of "No events found."                           |
| Safety and inclusion statements         | Direct, unflinching, no corporate hedging | "Transphobia... will not be tolerated and will result in immediate ejection"                |
| Error messages                          | Plain: what happened, what to do next     | "couldn't load events. refresh to try again" instead of "something went wrong on our end"   |
| Admin and settings UI                   | Clear, friendly, practical                | Warm without getting poetic                                                                 |

**Key patterns:**

- **Second person, present tense.** "we're bringing," "you won't want to miss," "bring your beautiful self."
- **"By and for."** Events and spaces are made _by_ the community _for_ the community.
- **Sensory and physical language.** "stomping feet," "mandatory ass shaking," "sweaty techno," "punishing closer."
- **House-party DJ bios.** Introduce artists like you are introducing a friend at a party, not pasting a press kit.
- **Warm logistics.** "bring a snack and your best dancing shoes" instead of "food and proper footwear recommended."
- **Playful innuendo.** Sex-positive without being explicit: "a playroom to put up your decency ;)"
- **Plain political solidarity.** State it directly without hedging or burying it.
- **NOTAFLOF.** Mention it naturally as part of the culture.
- **Casual punctuation.** Playful semicolons, `:)` and `;)` are fine. Avoid em dashes.
- **Kaomoji.** Use them as a warm signature in emails, confirmations, and celebratory states: `:3`, `(^_^)`, `\o/`, `(｡•̀ᴗ-)✧`, `(っ˘ω˘ς)`. One strong kaomoji beats five stacked ones. Keep them out of safety, identity, payment, and account-security copy.
- **Spaces between words.** Never use underscores in UI copy.
- **No `//` prefix on UI text.** It reads as a code comment and pulls the brand into programmer territory. The monospace font already carries the retro-futurist tone.

**Sacred-space copy ethics:**

- Do not commercialize or trivialize the underground, queer and trans community safety, vetting, or intimacy.
- Never frame access as a purchasable identity, initiation, scene credential, or shortcut into "the underground." Braket supports communities; it does not sell belonging.
- Avoid turning subculture into a product pitch: "verify and you're in," "join the underground," "unlock the scene," "exclusive access," "VIP underground."
- Use "underground" descriptively and sparingly, never as a conversion hook. Name the concrete action instead: verifying an email, finishing vetting, buying a ticket, checking event details, or receiving a payout.
- Turn the volume down when copy touches safety, vetting, money, identity, or community trust. Stay warm without making light of the stakes.

**Anti-patterns:**

- Corporate SaaS: "We're excited to announce," "streamline your experience," "No events found."
- Code-comment aesthetics: `// Section Title`, `/* label */`. The brand is an underground warehouse, not a terminal.
- Press releases or Resident Advisor listings
- Corporate DEI copy: "we celebrate diversity," "committed to fostering an inclusive workplace."
- Influencer slang: "obsessed," "literally dying," "slay."
- Scene-as-product copy: "Welcome to the underground, verify and you're in," "unlock the underground," "exclusive access to queer nightlife."
- Detached third-person descriptions.
- AI filler: "comprehensive," "robust," "seamless," "ensures," "leverage," "utilize."
- Overly literary purple prose.

**Emotional arc:**

- **Pre-login and public pages.** Warm and grounded, made by people who know why these spaces matter. Keep a light touch without turning entry into a conversion funnel.
- **Post-login and dashboard.** Belonging and familiarity. Safe, identity-affirming, and warm, like a space that is yours.
- **Event pages.** Full expression. Poetic, sensory, and excited. This is where the voice is loudest.
- **Checkout and transactional.** Warm and clear. Help someone get to the party instead of sounding like a store.

## Product Principles

### Community safety through design

Vetting, access controls, and identity features show that this space is protected. Design these flows to feel clear, secure, and human instead of like a corporate compliance form.

## Accessibility & Inclusion

WCAG 2.2 AA minimum, including 24px minimum touch targets, reduced motion support, high contrast ratios, skip links, and visible focus rings. The community includes people with disabilities, so accessibility is non-negotiable. Never trade accessibility for aesthetics.
