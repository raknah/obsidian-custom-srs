[Custom SRS](../README.md) › [Learning](learning.md) | **Facts** | [Poems](poems.md) | [Choosing](choosing.md) | [Languages](languages.md) | [Browser](browser.md) | [Settings](settings.md) | [Your data](data.md)

# Facts

Facts are flashcards written in your notes, for what does not need a canvas. The card stays where you wrote it. The plugin reads the note and never writes in it.

- [Write a card](#write-a-card)
- [Add them](#add-them)
- [Learn them](#learn-them)
- [When a note changes](#when-a-note-changes)
- [Keys](#keys)

![A card written in a note is found, added and then asked](../images/facts.gif)

## Write a card

```markdown
Which planet is closest to the Sun? :: Mercury #flashcard
```

- `::` makes one card. `:::` makes one each way.
- A line with `#flashcard` and no `::` is a question. The answer is the block below it, up to `---`, a heading or the next card.
- A note with `flashcard` among its tags makes every line with `::` a card.
- **Cloze** (`==hidden==` or `{{hidden}}`) is off by default.
- **Whole notes**: the property `cards: headings` makes each heading ask for the text under it. `cards: table`, with `ask` and `answer` naming columns, makes each row one card for each answer column.

The tag, the separators and the folders that are read are under *Settings > Flashcards in notes*. Folders whose names start with `_` are never read.

## Add them

The **Facts** page says how many cards were found. *Found in your notes* lists them. Those with a tick are added. The rest go to *Left out* and are not offered again until you bring them back. Nothing is asked before you press *Add*.

*Add new ones by themselves*, off by default, adds what you write later without a visit.

## Learn them

Facts are part of **Learn**: words first, then facts, then canvases. *Learn facts* on their page asks only them.

Cards are sorted into decks by folder or by tag. *What counts*, on the title of the page, chooses the decks. By default there are ten new facts and 15 minutes a day. New facts come from your decks in turn, or [newest first](learning.md#newest-first) if you choose that.

## When a note changes

- Moving a card, renaming the note or correcting the answer keeps its history.
- A reworded question keeps it too when it is plainly the same card.
- If a question is gone, the card is not asked. It is listed under *Not in your notes any more*, and comes back with its history when the question does.

## Keys

| Key | What it does |
| --- | --- |
| **Space** | Show, then *Good* |
| **1 2 3 4** | Again, Hard, Good, Easy |
| **O** | Open the note at that line |
| **X** | Set the card aside |
| **Z** | Take back the last answer |
| **Cmd/Ctrl + 1 to 7** | Flag |
| **Esc** | Close |

Next: [Poems](poems.md)
