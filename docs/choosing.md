[Custom SRS](../README.md) › [Learning](learning.md) | [Facts](facts.md) | [Poems](poems.md) | **Choosing** | [Languages](languages.md) | [Browser](browser.md) | [Settings](settings.md) | [Your data](data.md)

# Choosing what you study

- [What counts](#what-counts)
- [Subjects](#subjects)
- [Curricula](#curricula)
- [Plans](#plans)
- [Drills](#drills)
- [Flags](#flags)
- [Hiding canvases](#hiding-canvases)

![What counts, a new drill, and one subject's page](../images/choose.jpg)

## What counts

Click the title of the Canvases page (*All canvases ⌄*). One sheet decides which canvases reach the page, the status bar and Learn: a plan, curricula, subjects and tags. The last line tells you how many cards that leaves.

The browser ignores this choice and always shows every canvas.

## Subjects

By default each top folder is a subject. In *Settings > Subjects* you can use tags instead, merge folders, rename subjects and pick their colours. *Settings > What it sees* chooses which folders are tracked at all. Folders whose names start with `_` are always left out.

## Curricula

A curriculum is anything you study for: a year, an exam, a course. List yours in *Settings > Curricula*, one per line. Then put canvases in them:

- with the **cap** beside the sign-off tick,
- with the right-click menu,
- many at once in the [browser](browser.md),
- or with a `curriculum` property in the canvas.

Tick the ones you study now in *What counts*. The others keep their schedule and wait.

## Plans

A plan is *What counts*, remembered, with a finish date and minutes a day. Make one with *New plan* on the same sheet. The page then shows the days left and how many canvases to read a day.

![A plan is chosen, and the panel then counts only its canvases and the days left](../images/plan.gif)

Tick *This is an exam date* and intervals leave room for a few last reviews before it.

## Drills

A drill is a temporary deck: go through it once and it is gone. Press *New drill* on the Canvases page and pick a preset, such as *Missed last time*, or type any [search](browser.md#search).

![A drill of the canvases missed last time is started, and the first is recalled](../images/drill.gif)

Cards that are due get a real rating. The others are practice: your misses are noted, and no date moves.

## Flags

Seven colours for any card. Use the flag in a canvas's title bar, or **Cmd/Ctrl + 1 to 7** while reviewing. Name them in *Settings > Flags*, for example red for "check the source". Find them with `flag:red`.

## Hiding canvases

- Right-click a canvas and choose *Hide from SRS*, or
- give the canvas the property `srs: hide`.

Canvas properties (`srs`, `curriculum`, `tags`) are read from the canvas's `metadata.frontmatter`, where [Advanced Canvas](https://github.com/Developer-Mike/obsidian-advanced-canvas) keeps them. Everything else works without that plugin.

Next: [Languages](languages.md)
