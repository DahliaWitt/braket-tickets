# Where the Stripe skills come from

`stripe-best-practices`, `connect-recommend` and `connect-required-verification-information` are unmodified copies from [stripe/ai](https://github.com/stripe/ai), folder `skills/`, commit `e6d591ccdc74f8a303709bbec7484fb43a3b4d7d`, taken on 2026-12-24.

`braket-stripe-rules` is written for this repository and overrides them.

## Why these three

They cover what this codebase does with Stripe: payments, Connect charges and refunds, and connected account onboarding.

The other upstream skills run payment, account or CLI commands, need the Stripe MCP server, or cover products this project does not use. Nothing from `providers/` is included, so there are no plugin manifests, hooks or telemetry scripts.

## Updating

The three skills are not listed in `skills-lock.json`, so the weekly `Skills Update` workflow leaves them at this commit. To update, copy the folders from a newer upstream commit, read the full diff, and change the commit above.

## Upstream license

The license below applies to the three copied skills.

```text
The MIT License (MIT)

Copyright (c) 2024–2025 Stripe

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
