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
- [Speak instead of typing](#speak-instead-of-typing)
- [Your own sentences](#your-own-sentences)
- [A language on the side](#a-language-on-the-side)
- [More words in English](#more-words-in-english)
- [Words from your reading](#words-from-your-reading)

## How a word is learnt

The front shows pictures and no English. The back shows the word, its sound, IPA and a sentence. Press **E** if you need the English: the word's, and each sentence's.

![Words are recalled from sentences with a gap, and then shown with more sentences](../images/words.gif)

One note serves every language you learn. Here the German side of another word, and a Greek word met for the first time:

![A German word with its article, IPA and a sentence; a new Greek word shown whole](../images/word-more.jpg)

A new word is shown whole first, with its meaning and the sentences you know it from, then asked a few cards later. Each word is asked in two ways, *say it* and *hear it*, at most one a day. A third, *read it*, can be switched on.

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

The Words page decides where new words come from:

1. *Words of your sentences*, in the order you met them, if the language has a [course](#sentences-in-order).
2. *Words you added*, with *New word*, by import or while reading.
3. Sets you make with *New set*, from a folder or a tag.

**A list with ranks** (`el-rank`, or a column of ranks in an import) is offered only as a set since version 0.6.0. Press *New set* and name its folder or tag. Its words then come in the order of their rank. The sets *Most frequent 500* and *All words* are gone.

## Sentences

With a local model running, *Sentences* builds practice sentences from words you have met. Practice schedules nothing. Save a sentence and it becomes a card.

## Sentences in order

With a **course file** you learn from whole sentences, in an order where each adds about one new word. [greek-course.json](../courses/greek-course.json) holds 2,593 for Greek. To use it, add Greek (`el`) as a language and save the file in your vault as `languages/greek/greek-course.json`. If you had the earlier file of 150 sentences, replace it: the sentences you have met keep their history.

*Learn* takes the sentences first and goes on to their words. *Start* on the Sentences page asks only sentences.

![Greek sentences are shown whole with the sound and meaning of each word, then asked from the English, and one returns with a new word in it](../images/sentences.gif)

The film was made before sentences had four ratings. Its microphone is [added separately](#speak-instead-of-typing), and its voice is not part of the download.

- **A new sentence** is shown whole a few times before you are asked: its English, and the sentence with the sound and meaning of each word under it. Repeat it aloud. You can also write it. **Enter** goes on. The dots at the top count: twice for a sentence made of words you have met, once more for each new word, at most five times, and three in a day.
- **Then only the English is shown.** Say it first. **Tab** gives you the next word if you are stuck. **Enter** shows the sentence and puts dots under what you wrote differently.
- **Rate it**: **1** Again, **2** Hard, **3** or **Enter** Good, **4** Easy. *After 5* on a button means after five other sentences, *8d* in eight days. After *Again* you see it whole twice more first.
- **Tab** (*I know it*) while a sentence is shown whole skips the other showings: the English is asked next.
- **The words change.** A sentence you can say comes back with another word in it: *Πίνω καφέ*, then *Πίνω νερό*. A word you have not met is underlined and shown first. 33 of the Greek sentences do this so far.
- **Press a word** to see what it is and the sentences you know it from.
- **Cmd/Ctrl + Z**, or the arrow at the top, takes back the last step. The key works while the line is empty. **Esc** closes.

What you write is compared, not graded, and not saved. Spelling that sounds the same is not marked, also when the same sounds are cut into other words, and nor are the names the file lists. On the Sentences page you set how many new sentences are recommended for a day, how often you see one before you are asked, and whether the words change. *Word by word* and *Pronunciation* there turn off the lines under each word. Sentences share the daily minutes of your words.

**More than the day's number.** When the day's new sentences are done, the last card and the Sentences page offer **10 more**: **Enter** takes them, **Esc** closes. There is no upper limit, and tomorrow starts at your number again. What is due comes first. Everything you meet comes back, so a day of 50 makes the next days longer.

**If you know some of the language already**, press *Where you begin* on the Sentences page. It lists one sentence of every 200: choose the first you could not say at once. What stands before it is never offered as new, and you can change it at any time. From then on a new sentence is asked in English before you have seen it. Turn that on or off yourself with *Ask me first*. *Easy* puts the sentence days away; after *Again* it is shown whole like any new one, and nothing counts as forgotten.

Good to know about the Greek file:

- **No native speaker has checked it.** 1,840 sentences were written by people on [Tatoeba](https://tatoeba.org), 753 by a language model. The order, the meanings and the pronunciation were made with a language model and simple rules. In 17 sentences the names are changed to Greek ones.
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

A course can also bring its words, so that they get cards: `words` in a sentence names the dictionary form behind each word (or `null`), and `lexicon` at the top of the file says what each of those is. `swaps` in a sentence holds its versions with another word, each written out whole. The Greek file shows all three.

## Speak instead of typing

On a Mac with Apple silicon and macOS 26 you can say your sentences. This needs one small program besides the plugin. Paste this into Terminal:

```bash
curl -fsSL https://raw.githubusercontent.com/raknah/custom-srs-microphone/main/install.sh | sh
```

Then start a lesson with sentences and press the microphone at the top right. What you say appears in the line, and a sentence said right shows itself. Your speech is recognised on your Mac and goes nowhere else. [Its page](https://github.com/raknah/custom-srs-microphone#readme) has the keys, the source, and how to remove it.

**On a phone** you need nothing extra. The keyboard stays away until you press the microphone in the bottom row; then dictate with the phone's own keyboard, in the language you have set on it, or type. The same button puts the keyboard away.

## Your own sentences

Once you have known a word, and a sentence with it, for about a week, *Learn* ends with *Make a sentence with …*, three a day. It needs a course with words, so for now this is Greek. What you leave comes first the next day.

- **Write it.** You need no Greek keyboard: *thelo na pao spiti* becomes *Θέλω να πάω σπίτι*. At least three words, and not a sentence you were given.
- **Tab** (*Remind me*) shows sentences you know with the word. **Shift + Tab** gives another word. **Enter** checks.
- **Then you see what it says in English**, and how DeepL would write it if that differs. This is another way to say it, not a mark. It needs a DeepL key or a local model; without either you compare it with sentences you know.
- **Enter** keeps it, and from the next day it is asked like the others. After three weeks the word returns, with a second one to use beside it.

*Your own sentences a day* on the Sentences page sets the number; 0 turns them off.

## A language on the side

For a language you only want to keep. On its page choose *⋯ > Put on the side*, or *On the side* in *Settings > Languages*.

- **Due** is then only what you are about to forget, at most 5 minutes a day, after your other languages.
- **Everything else** waits under *More* on the language's page, without a number and not on Today. Every answer there counts.
- **New words** come only if you add them.
- **New sentences** of a course come only when you ask for ten of them.

*⋯ > Learn as usual* goes back. Your history does not change either way. The two values, 0.80 and 5 minutes, are in Settings under the language.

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
