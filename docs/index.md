---
layout: home
hero:
  name: SyTUI
  text: Terminal apps that feel like the web
  tagline: React components, Tailwind classes and a Rust engine. No Chromium, no webview.
  actions:
    - theme: brand
      text: Get started
      link: /getting-started
    - theme: alt
      text: Components
      link: /components/
features:
  - title: React and Tailwind
    details: Write React 19.3+ components and style them with Tailwind v4 classes, compiled by the official compiler.
  - title: Rust engine
    details: Layout, input, focus, scrolling and rendering run natively. TypeScript handles components and state.
  - title: Pixels or cells
    details: Kitty graphics where the terminal answers, styled cells everywhere else, with the same layout.
---

# SyTUI

SyTUI is a library for building terminal applications the way you build web applications, without
Chromium, webviews or browser engines.

![A SyTUI editor layout with a file tree, tabbed code pane and status bar, drawn with Kitty graphics](public/media/hero.png)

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
- Guides: [three worked apps](guides/worked-apps.md), [product guide](guides/product-guide.md), [API](guides/api.md),
  [size, width and words](guides/sizing.md), [slow links](guides/slow-links.md),
  [debugging](guides/debugging.md), [testing in CI](guides/testing-ci.md),
  [running programs](guides/running-programs.md),
  [updating from outside React](guides/updating-from-outside.md),
  [serving over SSH](guides/serving-over-ssh.md), [the CSS you can write](guides/css.md).
- Coming [from Ink](guides/from-ink.md) or [from the web](guides/from-web.md).
- [Platforms](platforms.md): which platforms and terminals have been built, tested and recorded.
- [Threat model](threat-model.md): what leaves your machine, what is trusted and the known limits.
- Reference: [environment variables](reference/environment.md), [error codes](reference/error-codes.md).
- [Advanced options](guides/api.md#advanced-options): route knobs and custom
  surfaces. Getting started never needs them.
- The showcase is the live demo of every component: from a checkout, `pnpm run showcase`.
- [Development](development.md), [architecture](architecture.md), [release](release.md).

## For agents

The site publishes [`llms.txt`](https://synthryn.com/sytui/docs/llms.txt), an index of every page with a Markdown copy next
to each page. The [SyTUI agent skill](https://synthryn.com/sytui/docs/skills/sytui/SKILL.md) teaches a coding agent to build
SyTUI apps; its source is [`skills/sytui/SKILL.md`](../skills/sytui/SKILL.md) in the repository.
