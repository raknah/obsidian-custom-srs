[Custom SRS](../README.md) › [Learning](learning.md) | [Facts](facts.md) | [Poems](poems.md) | [Choosing](choosing.md) | **Languages** | [Browser](browser.md) | [Settings](settings.md) | [Your data](data.md)

# Languages

- [How a word is learnt](#how-a-word-is-learnt)
- [Add a language](#add-a-language)
- [Add a word](#add-a-word)
- [The word note](#the-word-note)
- [Import a list](#import-a-list)
- [Which words come next](#which-words-come-next)
- [Basic words](#basic-words)
- [Sentences](#sentences)
- [Sentences in order](#sentences-in-order)
- [More words in English](#more-words-in-english)
- [Words from your reading](#words-from-your-reading)

## How a word is learnt

The front shows pictures and no English. The back shows the word, its sound, IPA and a sentence. Press **E** if you need the English: the word's, and each sentence's.

![Words are recalled from sentences with a gap, and then shown with more sentences](../images/words.gif)

One note serves every language you learn. Here the German side of another word, and a Greek word met for the first time:

![A German word with its article, IPA and a sentence; a new Greek word shown whole](../images/word-more.jpg)

A new word is shown whole first, then asked a few cards later. Each word is asked in two ways, *say it* and *hear it*, at most one a day. A third, *read it*, can be switched on.

## Add a language

*Settings > Custom SRS > Languages > Add a language*: a name and its two-letter code, such as `el` for Greek or `ja` for Japanese. The title of the Languages page switches between them.

If you add a language later, the command *Add a language to your vocabulary notes* fills it into the notes you already have. You check each word before it is saved.

## Add a word

Press the **Add a word** icon in the left ribbon, *New word* on the Languages page, or select a word in a note and run *Languages: add a word*.

1. **Type the word** and press **Enter**. Words you already have show a tick while you type.
2. **Look at what was found**: the word with its article, its English, an example, pictures. Correct anything. The round arrow by the example shows another one.
3. **Cmd/Ctrl + Enter** adds it, and the window is ready for the next word. Nothing is written before that.

![A Greek word is typed in Latin letters, a photograph is chosen, and its note is made](../images/addword.gif)

A word you already have shows its note as it is, and you can add an example or a picture to it. *Also in …* looks up the same thing in another of your languages.

The words come from Wiktionary, the examples from Tatoeba. [Your data](data.md#what-goes-online-and-what-it-reads-outside-your-vault) says what is sent. It works with no accounts at all. Two optional helpers:

- **DeepL** translates. Add a key in *Settings > Languages*.
- **A model on your own computer**, through [LM Studio](https://lmstudio.ai) or any OpenAI-compatible server, suggests picture searches and names words Wiktionary lacks.

Press **P** on a word card to add pictures, a recording and IPA later. Files are saved in your vault with their credits.

## The word note

One note per thing, named by its English word. You can also write it by hand:

```markdown
---
cards: vocab
pos: noun
el: το μήλο
de: der Apfel
---
![[apple 1.jpg]]
![[apple 2.jpg]]

## el
/ˈmi.lo/ ![[μήλο.ogg]]
- Δάγκωσα το κρύο μήλο.

## de
/ˈap͡fl̩/
- Der Apfel ist kalt.

## Memory

## en
apple
```

- **Properties**: `cards: vocab`, `pos`, and one headword for each language code, with its article.
- **Top**: pictures. Several make a collage, shuffled each time.
- **A section per language**: IPA and a recording on the first line, then sentences as a list. A sentence's English goes on a line indented under it; one ending `*machine*` was translated by a model. A sentence with none is translated when you press **E**.
- **Memory**: optional, a moment of your own with the thing.

Optional properties: `el-forms: [μήλα]` lists other forms used in the sentences, and `el-rank: 120` sets the order of new words. A headword that contains a comma must be a list: `el: ["ο, η, το"]`.

For words like *and* or *the*, write `pos: function`. They are learnt from sentences, not pictures.

## Basic words

Little words such as *and*, *not* or *I* are better looked up than drilled. Put them in one note and they make no cards:

```markdown
---
cards: basic-words
---
## Greek
- και — and
- δεν, δε — not
```

A heading per language, a line per word. A listed word leaves Learn and the counts in that language only; its note and history stay, and deleting the line brings its cards back. Open the list from *Basic words* on the Languages page, with **B** on a word card, or with the command *Languages: basic words list*.

A fill-in-the-blank card also shows the sentence's English under the blank, so that only one word fits. *Settings > Languages > English under a blank* turns this off.

## Import a list

The command *Languages: import vocabulary* reads CSV, TSV, JSON and Anki's *Notes in Plain Text* export. You match the columns to fields (English, headword, IPA, sentences, pictures, rank and others) and see the result before anything is written. Existing notes are never overwritten.

Anki's `.apkg` files are not read: export as plain text instead.

## Which words come next

The Words page decides where new words come from: *My own words* first, then the most frequent. *New set* makes a set from a folder or a tag.

![Word sets, new words a day, and choosing pictures](../images/words.jpg)

## Sentences

With a local model running, *Sentences* builds practice sentences from words you have met. Practice schedules nothing. Save a sentence and it becomes a card.

## Sentences in order

With a **course file**, *Sentences* gives you sentences in an order where each adds one new word or one new structure. [greek-course.json](../courses/greek-course.json) holds 150 for Greek. To use it, add Greek (`el`) as a language and save the file in your vault as `languages/greek/greek-course.json`.

Press *Start* on the Sentences page, or use the command *Languages: sentence session*.

![Greek sentences come one by one, with the sound and meaning of each word below](../images/sentences.gif)

- **A new sentence** shows its English, and the sentence with the sound and meaning of each word under it. Repeat it aloud. You can also write or dictate it. **Enter** goes on.
- **A returning one** shows only the English. Say it first. **Enter** shows the sentence and puts dots under what you wrote differently. **Enter** again means you knew it; **Shift + Enter** asks it again soon.
- **Cmd/Ctrl + Z**, or the arrow at the top, takes back the last step. The key works while the line is empty. **Esc** closes.

What you write is compared, not graded, and not saved. Spelling that sounds the same is not marked, also when the same sounds are cut into other words, and nor are the names the file lists. How many new sentences you get a day is set on the Sentences page; they share the daily minutes of your words. *Word by word* and *Pronunciation* there turn off the lines under each word.

Good to know about the Greek file:

- **No native speaker has checked it.** The sentences were written by people on [Tatoeba](https://tatoeba.org). Their order, meanings and pronunciation were made with a language model and simple rules. In 19 sentences the names are changed to Greek ones, *Γιώργος* and *Μαρία*.
- **Correct what looks wrong** in the file. The sentence keeps its history.
- **It has no sound.** Give a sentence `"audio": "name.mp3"`, with the file anywhere in your vault, and it is spoken. *Once at 1.0×* on the card then says how often and how fast. Press it to change that, or use the keys: **Cmd/Ctrl + ↑ ↓** changes the speed, with **Shift** the times.

For another language, write a file of the same shape:

```json
{
  "lang": "de",
  "marks": true,
  "items": [
    {
      "id": "1",
      "text": "Ich habe Durst.",
      "english": "I'm thirsty.",
      "adds": { "word": "Durst" },
      "gloss": ["I", "have", "thirst"]
    }
  ]
}
```

Each sentence needs an `id` of its own and either a `word` or a `structure` in `adds`. `gloss` and `ipa` are optional, with one entry for each word. `"marks": true` means that accents and umlauts count when your text is compared. `"names": ["Anna"]` lists words that are never marked.

## More words in English

This part widens the vocabulary of a language you already speak, with no translation. Switch it on from the title of the Languages page. It makes a word list note for you to fill:

```markdown
---
cards: word-list
lang: en
---
## My words
- wistful: gently sad about something past or out of reach
```

- **A new word** counts once you have written a sentence of your own with it.
- **Find a word**: describe a feeling roughly, and the local model picks words from your list that may fit.

Without a model, sentences are kept without a comment and *Find a word* is a plain search. What you write goes to the model at the address in Settings, which by default is on your computer.

## Words from your reading

A word you came across can be kept with its meaning, without writing a sentence first. It is part of *More words in English*, which is switched on by itself when you keep your first word from [Literature Reader](https://github.com/raknah/obsidian-literature-reader).

- **While reading a PDF** in Literature Reader, double-click a word and press **W**. It is kept with its meaning, the sentence it stood in and *My reading*, which is how you understand it.
- **Anywhere else**, use *New word* on the page for your own language, or the command *Languages: add the selected or copied word (jargon)*.
- **One note a word**, however often you meet it. Each new sentence is added to it.
- **The same day.** Learn asks for a kept word from the day you keep it: the meaning first, and on a later day a sentence of your own. *Ask for a kept word the same day*, in *Settings > Languages*, turns this off.
- **A day's share.** At most 10 kept words are asked for the first time in one day, the oldest first.

**Details**, in *New word* for a word you have or in the reader after **W**, shows what the note says: meaning, your reading, kind, field and the word in your other languages. What is found for those languages is only offered. It comes from Wiktionary, and from DeepL if you have saved a key. With an example it gets a card of its own in that language.

**Meanings** are taken from your own note if it defines the word, else from Wiktionary or Wikipedia. Each has a switch under *Meanings* in *Settings > Languages*, and can be moved earlier. If none has the word, the word it is made from is looked up, such as *subitism* for *subitist*.

Next: [Browser and search](browser.md)
