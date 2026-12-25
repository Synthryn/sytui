# SyTUI

SyTUI is a library for building terminal applications the way you build web applications, without
Chromium, webviews or browser engines.

SyTUI is alpha: APIs can change between releases. [Install it](getting-started.md#install) with
`npm i @synthryn/sytui react`.

You write React components styled with Tailwind classes. A Rust engine renders them, preferring
Kitty graphics (pixels) and falling back to terminal cells with the same layout.

## What works, what cannot

Most of Tailwind v4 works on both routes. A terminal cannot blur, blend or place arbitrary
images in a cell, and some utilities are accepted without effect. [Limitations](limitations.md)
says exactly which and why; [Tailwind support](tailwind-support.md) lists every probed utility
per route.

## Where to go

- [Getting started](getting-started.md): install, a first app, tests.
- [How SyTUI works](concepts.md): components, engine and routes.
- Guides: [product guide](guides/product-guide.md), [API](guides/api.md).
- [Platforms](platforms.md): which platforms and terminals have been built, tested and recorded.
- Reference: [environment variables](reference/environment.md), [error codes](reference/error-codes.md).
- [Advanced options](guides/api.md#advanced-options): route knobs and custom
  surfaces. Getting started never needs them.
- The showcase is the live demo of every component: from a checkout, `pnpm run showcase`.
- [Development](development.md), [architecture](architecture.md), [release](release.md).

## For agents

The site publishes [`llms.txt`](https://synthryn.com/sytui/docs/llms.txt), an index of every page with a Markdown copy next
to each page. The [SyTUI agent skill](https://synthryn.com/sytui/docs/skills/sytui/SKILL.md) teaches a coding agent to build
SyTUI apps; its source is [`skills/sytui/SKILL.md`](../skills/sytui/SKILL.md) in the repository.
