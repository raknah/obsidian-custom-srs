[Custom SRS](../README.md) › [Learning](learning.md) | [Facts](facts.md) | [Poems](poems.md) | [Choosing](choosing.md) | [Languages](languages.md) | **Browser** | [Settings](settings.md) | [Your data](data.md)

# Browser and search

Open it with *Browse ↗* in the panel, or the command *Browse canvases and cards*. It has a tab each for canvases, vocabulary, sentences and [facts](facts.md).

![The browser is searched, a row is selected and its details are shown](../images/browse.gif)

## Search

Words match anywhere. Put `-` before a term to exclude it, and quotes around a phrase. The same terms work in [drills](choosing.md#drills).

| Term | Finds |
| --- | --- |
| `is:unread` `is:signed` | not signed off yet; signed off |
| `is:new` `is:learning` `is:due` | the three counts |
| `is:missed` | cards missed last time |
| `is:today` | signed off today |
| `is:hidden` `is:current` | hidden; in a curriculum you study now |
| `flag:red` `flag:any` `flag:none` | flags |
| `lapses>2` `reviews<=1` | numbers |
| `tag:renal` | a tag and everything below it, such as `renal/tubules` |
| `subject:` `curriculum:` `path:` | part of the name |
| `lang:el` `kind:noun` | words of one language or kind |
| `is:nopicture` `is:noaudio` | words that lack one |
| `is:basic` | words in your basic words list |

For example, `subject:pharmacology is:missed -flag:any`.

## Select and act

- **Click** a row to select it. **Cmd/Ctrl-click** adds one, **Shift-click** adds a range.
- **Enter** opens, **Esc** clears.
- **The bar at the bottom** acts on the selection: curriculum, tag, flag, hide, drill.
- **The pane on the right** shows everything the plugin knows about one row, with room for a note.

Tags and notes added here are kept in the plugin's log, not in the canvas.

Next: [Settings and scheduling](settings.md)
