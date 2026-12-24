[Custom SRS](../README.md) › [Learning](learning.md) · [Choosing](choosing.md) · **Languages** · [Browser](browser.md) · [Settings](settings.md) · [Your data](data.md)

# Languages

- [How a word is learnt](#how-a-word-is-learnt)
- [Add a language](#add-a-language)
- [Add a word](#add-a-word)
- [The word note](#the-word-note)
- [Import a list](#import-a-list)
- [Which words come next](#which-words-come-next)
- [Basic words](#basic-words)
- [Sentences](#sentences)
- [More words in English](#more-words-in-english)

## How a word is learnt

The front shows pictures and no English. The back shows the word, its sound, IPA and a sentence. Press **E** if you need the English: the word's, and each sentence's.

![Front: two photographs of a hedgehog. Back: the Greek word, IPA and part of speech](../images/word.jpg)

One note serves every language you learn. Here the German side of another word, and a Greek word met for the first time:

![A German word with its article, IPA and a sentence; a new Greek word shown whole](../images/word-more.jpg)

A new word is shown whole first, then asked a few cards later. Each word is asked in two ways, *say it* and *hear it*, at most one a day. A third, *read it*, can be switched on.

## Add a language

*Settings > Custom SRS > Languages > Add a language*: a name and its two-letter code, such as `el` for Greek or `ja` for Japanese. The title of the Languages page switches between them.

If you add a language later, the command *Add a language to your vocabulary notes* fills it into the notes you already have. You check each word before it is saved.

## Add a word

Press **New word** on the Languages page, or select a word in a note and right-click. Type it in any of your languages or in English, then press *Look up*. You get suggestions from several sources; correct them, tick pictures, and press *Create*. Nothing is written before that.

It works with no accounts at all. Two optional helpers do more of the typing:

- **DeepL** gives the word in your other languages. Add a key in *Settings > Languages*.
- **A model on your own computer**, through [LM Studio](https://lmstudio.ai) or any OpenAI-compatible server, names the note and suggests picture searches.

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

Without a model, sentences are kept without a comment and *Find a word* is a plain search. What you write goes only to the model on your computer.

Next: [Browser and search](browser.md)
