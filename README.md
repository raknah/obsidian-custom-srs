# Custom SRS

Spaced repetition for [Obsidian](https://obsidian.md) canvases, languages and flashcards in your notes. You review a canvas on the canvas itself, card by card, and learn words from notes with pictures, sound and example sentences. FSRS-6, the scheduler Anki offers, decides when each one comes back.

**[See it in use](https://raknah.github.io/entropic/custom-srs.html)**: short films, and five canvases you can review in the browser without installing anything.

![A canvas is recalled in place: cards are covered, one is peeked at, Show uncovers the rest, a missed card is marked and the canvas is rated](images/review.gif)

- **Canvases**: hide the text, recall it, show it, click the cards you missed. Missed cards bring the canvas back sooner.
- **Languages**: whole sentences first, in an order that adds about one new word at a time, then the words in them, then sentences of your own. One note per word, for any number of languages at once.
- **Facts**: flashcards written in ordinary notes. You choose which to add, and the card stays in your note.
- **Poems**: one at a time, for their own sake, and learnt by heart if you wish. They stay apart from *Learn*.
- **Your files stay yours**: the plugin never writes inside a canvas. Your history is a plain text log in your vault.

## Contents

| Page | What it covers |
| --- | --- |
| [Install](#install) | Two ways to install |
| [First ten minutes](#first-ten-minutes) | From an empty plugin to your first review |
| [Learning](docs/learning.md) | Reading, signing off, reviewing, keys, what happens when a canvas changes |
| [Facts](docs/facts.md) | Writing flashcards in notes, adding them, decks, what happens when a note changes |
| [Poems](docs/poems.md) | Reading, finding, learning by heart |
| [Choosing what you study](docs/choosing.md) | Subjects, curricula, plans, drills, flags, hiding |
| [Languages](docs/languages.md) | Word notes, new words, sentences in order, your own sentences, a language on the side, importing, English vocabulary, words kept from reading |
| [Browser and search](docs/browser.md) | Every search term, bulk actions |
| [Settings and scheduling](docs/settings.md) | Where each setting is, how FSRS is used |
| [Your data](docs/data.md) | Files, sync, backups, what goes online |

## Install

Needs Obsidian 1.8.7 or later. It is made for a computer. It can also be switched on on a phone, where you review by touch; that has been tried on an iPhone simulator, not yet on a real phone. See [Your data](docs/data.md#on-a-phone).

![Custom SRS on an iPhone: the Today page with 68 minutes and the button Learn, a canvas with its cards covered, the same canvas with the four ratings, and a Greek sentence with each word explained](images/phone.webp)

The pictures come from an iPhone simulator, where the buttons at the top and bottom of Obsidian are redrawn after the real ones.

**By hand**

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest).
2. Put them in `<your vault>/.obsidian/plugins/canvas-srs/`.
3. Restart Obsidian and turn on **Custom SRS** in *Settings > Community plugins*.

**With [BRAT](https://github.com/TfTHacker/obsidian42-brat)**: *Add beta plugin*, then this repository's address. BRAT also installs updates.

## First ten minutes

1. **Open the panel** with the layers icon in the left ribbon. Every canvas in your vault is already listed, and each top folder is a subject.
2. **Read a canvas** and tidy it until it is the version you want to remember.
3. **Sign it off** with the tick in its title bar. It is now a *New card*.
4. **Press Learn.** Recall what each card says, press **Space** to show it, click the cards you missed, then rate with **1** to **4**.
5. **Come back tomorrow** and press **Learn** again.

Which key was it? Point at the faint **⌘** on a card, or press **?**.

To learn a language as well, add it in *Settings > Custom SRS > Languages*, then press the **Add a word** icon in the left ribbon. See [Languages](docs/languages.md). The panel also has a page for [Facts](docs/facts.md).

![The three pages of the panel: Today, Canvases and Languages](images/panel.jpg)

## Limits

- **Flashcards written in ordinary notes** (`Question :: Answer`) are asked only once you have added them, on the Facts page.
- **Groups of canvases**, mentioned in a few settings, are built around the author's own folders and do nothing in other vaults yet.
- **One developer, one vault.** It is used daily with about 450 canvases and 3000 words, but few other setups have been tried. Please [report what breaks](../../issues).

## Related

- [Literature Reader](https://github.com/raknah/obsidian-literature-reader): a PDF beside its note. A word you keep there is asked here the same day.
- [Canvas Tools](https://github.com/raknah/obsidian-canvas-tools): open portals like links, cards that fit their text, a ruler and an eraser for a whole canvas.
- [Theme Settings](https://github.com/raknah/obsidian-theme-settings): a settings page for your theme.

Each works alone or together with the others. The pictures show the author's own theme; the plugin takes its colours from yours.

## Development

```bash
npm install
npm run check   # types, build, tests
```

The build lands in `dist/`. `src/core` has no Obsidian imports and holds the scheduling, the log and the parsers; `src/obsidian` is the interface. Comments that say *SPEC* and a number refer to a private design document.

## Licence and credits

[MIT](LICENSE). Scheduling by [ts-fsrs](https://github.com/open-spaced-repetition/ts-fsrs); see [third-party licences](THIRD-PARTY.md). Photographs and example sentences in the pictures are credited in [CREDITS](CREDITS.md).

The canvases shown are one student's study notes. Do not use them as medical advice.
