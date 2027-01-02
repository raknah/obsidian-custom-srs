[Custom SRS](../README.md) › **Learning** | [Facts](facts.md) | [Poems](poems.md) | [Choosing](choosing.md) | [Languages](languages.md) | [Browser](browser.md) | [Settings](settings.md) | [Your data](data.md)

# Learning

- [Words used here](#words-used-here)
- [Read and sign off](#read-and-sign-off)
- [Review a canvas](#review-a-canvas)
- [Learning steps](#learning-steps)
- [Daily limits](#daily-limits)
- [Newest first](#newest-first)
- [When a canvas changes](#when-a-canvas-changes)
- [Keys](#keys)

## Words used here

- **Read**: your first pass through a canvas.
- **Sign off**: the tick that ends reading and turns the canvas into a *New card*.
- **New, Learning, Due**: never rated; in its first short steps; learnt and due today.
- **Lapse**: *Again* on a card you had already learnt.

## Read and sign off

Three ways to sign off: the **tick** in the canvas's title bar, the right-click menu, or the command *Sign off (this canvas)*. Click the tick again to undo.

![A canvas is read and signed off with the tick in its title bar, and the number of new canvases goes up by one](../images/signoff.gif)

To read many in a row, press *Read …* on Today or Canvases. **Enter** signs off and opens the next.

## Review a canvas

**Learn** on Today takes everything waiting: words first, then [facts](facts.md), then canvases. *Learn canvases* on the Canvases page takes only those. [Poems](poems.md) learnt by heart wait apart.

1. **Before Show**, cards keep their headings and layout but hide their text. Click one to peek.
2. **Space** shows the canvas.
3. **Click every card you missed.** It gets a red ring. Click again to clear it.
4. **Rate** the canvas. Each button shows when you would see it next.

Each card on a canvas has its own memory. The canvas falls due when the average predicted recall of its cards drops to your target, so the cards you miss bring it back sooner. Cards you missed last time have a dashed orange outline next time.

If you click away, the session waits. *Go back* at the bottom of the panel returns to it.

![A review in dark mode](../images/review-dark.jpg)

## Learning steps

The same rules as Anki:

- **Again** goes back to the first step.
- **Hard** repeats the step.
- **Good** goes to the next step. After the last one, FSRS schedules the card in days.
- **Easy** skips the steps.

A canvas has one step of 10 minutes. Words, facts and saved sentences have two, 1 and 10 minutes. A word or fact whose minute is over comes next, before the others. [Sentences of a course](languages.md#sentences-in-order) count other sentences instead of minutes. Change the steps in [Settings](settings.md#card-types-and-fsrs).

## Daily limits

| What | By default | Change it in |
| --- | --- | --- |
| Due canvases | 60 minutes a day | *Settings > Learn*, or a plan |
| New canvases | no limit | *Settings > Card types and FSRS* |
| Due words and sentences | 20 minutes a day | *Settings > Languages* |
| New words | 10 a day in each language, [more if you ask](languages.md#sentences-in-order) | *Settings > Languages* |
| New sentences of a course | 10 a day, [more if you ask](languages.md#sentences-in-order) | the Sentences page |
| Sentences of your own | 3 a day, with a course | the Sentences page |
| A language [on the side](languages.md#a-language-on-the-side) | 5 minutes a day | *Settings > Languages* |
| Due facts | 15 minutes a day | *Settings > Flashcards in notes* |
| New facts | 10 a day | *Settings > Flashcards in notes* |
| New lines of poems | 2 a day | *Settings > Languages* |

What is over a limit moves to the next days, most overdue first. What you have answered today counts. **Keep going** gives you another stretch today.

The plugin learns how long you take over a canvas. Until you have done 20 reviews it assumes 5 seconds per card.

## Newest first

New canvases come in the order you signed them off, and new facts from your decks in turn. If your latest cards matter more to you than an old backlog, turn on **Newest first** in *Settings > Learn*.

- **Canvases** then start with the ones you signed off last.
- **Facts** start with the ones you added last. Those added on one day go by the `created` date in the properties of their note, such as `created: 2027-01-02`. Facts whose note has no such date come last of that day.
- Editing, renaming or moving an old card does not make it new.

Only the order of cards you have never answered changes. What is due, the daily limits, study plans, and the order of words and sentences stay as they are.

## When a canvas changes

- **Small edits**, such as a typo, change nothing. They add up until they count.
- **A real edit** restarts the memory of the cards you changed, and can bring the canvas back sooner.
- **An edit made elsewhere**, on another device or by a script, is listed under *Check* on the Canvases page.
- **An edit by an AI tool** can be told apart if the tool adds `"claude_write": {"id": "…", "at": "…"}` to the top level of the canvas file, with a new `id` each time. A signed-off canvas is then due at once, and the review opens on what changed.
- **Renaming or moving** a canvas keeps its history, inside Obsidian or outside it. If it was moved and edited at once outside Obsidian, or copied, *Vault check* on the Canvases page shows both and lets you link them.
- **Splitting a canvas** keeps its date: when it newly shows or links to a canvas you have not signed off, only the new one starts unread.
- **Deleting** a canvas takes it out of every count. Its history returns if you restore the file.

## Cards you keep forgetting

A word or fact you forgot three times after learning it says so when it comes back that day. A word offers to add a memory or a picture, and both can open their note, where you can reword it. The line returns after three more misses. It changes nothing by itself, and *Often forgotten* in *Settings > Languages* turns it off.

## Keys

The faint **⌘** on a card, on the bar of a canvas review and on a poem shows the keys that work at that moment. Point at it to see them, or click to keep the list open. **?** opens and closes it, **Cmd/Ctrl + /** also while you write. It is not shown on a phone.

| Key | While reviewing |
| --- | --- |
| **Space** | Show; on a word card, then *Good* |
| **1 2 3 4** | Again, Hard, Good, Easy |
| **Z** | Undo the last rating |
| **Cmd/Ctrl + 1 to 7** | Flag; the same number again clears it |
| **Esc** | End |

| Key | On a word card |
| --- | --- |
| **E** | Show English |
| **R** | Replay the sound |
| **P** | Add pictures, sound and IPA |

| Key | While reading |
| --- | --- |
| **Enter** | Sign off and open the next |
| **Shift + →** | Next without signing off |
| **Z** | Undo the last sign-off |

Keys for [facts](facts.md#keys) and [poems](poems.md#keys) are on their own pages.

Every action is also a command: *Settings > Hotkeys*, search for "Custom SRS".

Next: [Choosing what you study](choosing.md)
