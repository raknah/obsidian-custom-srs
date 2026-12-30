[Custom SRS](../README.md) › [Learning](learning.md) | [Facts](facts.md) | [Poems](poems.md) | [Choosing](choosing.md) | [Languages](languages.md) | [Browser](browser.md) | [Settings](settings.md) | **Your data**

# Your data

- [What it writes](#what-it-writes)
- [Sync](#sync)
- [On a phone](#on-a-phone)
- [Backups](#backups)
- [What goes online, and what it reads outside your vault](#what-goes-online-and-what-it-reads-outside-your-vault)
- [Uninstalling](#uninstalling)

## What it writes

- **Canvases**: nothing, ever.
- **Notes**: word notes, sentence notes, word lists and poem notes, when you create or change one through the plugin. If you learn from a [course](languages.md#sentences-in-order), a word you meet in its sentences gets a note by itself. A sentence of your own that you keep becomes a line in the sentence note. Notes with [facts](facts.md) are only read.
- **Files**: pictures and sounds you choose are saved in your vault.
- **Your history**: a hidden folder, `.srs/`, at the root of your vault.

| File in `.srs/` | Purpose |
| --- | --- |
| `log.<device>.jsonl` | Everything you did, one line each. It is only ever added to; even an undo is a new line. |
| `state.json`, `status.json` | Rebuilt from the log at each start. Do not edit them. |
| `backup/` | Compressed copies of the log |

Settings such as folders are in the plugin's own `data.json`. Your DeepL key is not: it stays on the device.

## Sync

Each device writes its own log, so two devices never edit the same file. The plugin reads them all and merges them. Your sync service must include hidden folders: iCloud and Git do. **Obsidian Sync does not sync hidden folders**; if you use it, choose a visible folder in *Settings > Storage*.

If a log looks damaged or has not finished downloading, the plugin stops writing and says so.

## On a phone

You review as on the computer, by touch. The answers of each device reach the other as soon as your sync service has brought them, with no restart. *Last answer on …* at the bottom of Today says what has arrived.

- **A card may come twice** if you answer on one device before the other has synced. Both answers are kept.
- **While a computer has a history in the vault**, the phone writes only its own log and leaves decisions about new, moved or changed files to the computer. The exceptions are notes you make or edit there yourself.
- **Settings** you change on the phone count there at once and are passed on through its log; the computer saves them. If you changed the same setting on both, the computer's stays.
- **A sentence you save on the phone** counts at once. The computer writes it into your sentence note.
- **An open session** drops the cards you have answered on the other device. A canvas review keeps its list until it ends.
- **A second copy of a word note**, such as `Hund 2.md`, is made by iCloud if you change the note on two devices at the same time. It does not count as another word, and *Vault check* names it. Compare the two and delete the one you don't need.

Custom SRS opens as a whole page on a phone. While a card is asked, Obsidian's bar at the bottom is away, and the ✕ at the top leads back to Today. What you need less often is behind the three dots at the top right: *Browse* and *New word* on a page, *Flag*, *Add a memory* and *Open the note* on a card.

**From the Home Screen or the Lock Screen**: in Apple's *Shortcuts*, make a shortcut with the action *Open URLs* and `obsidian://custom-srs?vault=NAME&open=learn`, with the name of your vault. Instead of `learn`: `today`, `word`, `poems` or `sentences`. Such a link only opens a page; it never rates or writes.

Update the plugin on all your devices: an older version does not know what a newer one writes for it.

This has been tried in tests and on an iPhone simulator, not yet on a real phone. Please [report what breaks](../../../issues).

## Backups

One compressed copy a day: the last 7 days, and one for each of the 4 weeks before.

## What goes online, and what it reads outside your vault

Reviewing canvases sends nothing. There is no account, no telemetry and no server of the author's.
Everything below is part of the language, word and poem features. Some of it starts by itself once you open the window concerned, as said in each case. There is no single switch for all of it: not using the feature is what turns it off.

Requests to Wikimedia, Tatoeba and Openverse name the program as `CustomSRS-Obsidian-plugin/0.1`. Like any web request, each one also shows the service your network address.

**Looking up a word** (optional)

- **Wiktionary** and **Wikipedia** get the word, and if neither has it, the word it is made from (*subitism* for *subitist*). This happens when you look up a new word, and when the *New word* window opens with a word already in it. *Settings > Languages > Meanings* has a switch for each. The *Details* window of a word also asks Wiktionary, and DeepL with your key (which also gets the dictionary meaning of the word, never what you wrote), for it in your other languages, and Tatoeba for examples.
- The command *Languages: add the selected or copied word (jargon)* takes what is selected, or else **what is on your clipboard**, if it is short enough to be a word or phrase (at most six words and 60 characters, on one line), and looks it up **at once**.
- **Wikipedia** (in your base language) gets the word, for the first two sentences of its article.
- **Tatoeba** gets the word, to find example sentences.
- If Literature Reader is installed too, selecting one to three words in a PDF looks them up the same way, **without a further press**, unless you have a note for them already.

**Pictures, sounds and pronunciation** (optional)

- **Wikimedia Commons**, **English Wikipedia** and **Openverse** get the search words. Adding a word starts a picture search by itself, and the *Pictures, sound, IPA* window starts searching for pictures, sounds, recordings and pronunciation as soon as it opens.
- Openverse is also asked, without your choosing it, when the Wikimedia picture search fails.
- Previews and the files you choose are downloaded from wherever the search result points. That can be a site other than the two above.
- If you drag a picture from a web page into that window, it is downloaded from that page's address.

**Translation** (optional)

- **DeepL**, only if you save a key. It gets your key and the text to translate: a word, a sentence, or the whole of a poem. A [sentence of your own](languages.md#your-own-sentences) is sent when you press *Check*, and its English is sent back to be translated again. Before translating, the plugin asks DeepL how much of the month's allowance is used, which sends the key alone.
- The key is kept in Obsidian's local storage on that device. It is not written to *data.json* and does not sync.

**A language model** (optional)

- Words, their meanings, the words you have learnt, your topics of interest, poems, what you type in *Find a word*, and sentences you write are sent to the model server at the address in Settings. The default, `127.0.0.1:1234`, is your own computer, and then they do not leave it. **If you enter another address, they are sent there.**
- Some of this happens without a press: naming a new word, writing and judging example sentences in a session, and translating a sentence when you ask to see its English.

**Poems** (optional)

- **Wikisource** gets your search words, or the title of the poem you choose.
- When you keep a poem that has a recording, **Wikimedia Commons** is asked who made it and the file is downloaded.
- Without a recording, a poem is read by your system's own voices.

**Outside your vault** (computer only)

- The computer's name, used to name this device's history file, which is inside your vault and syncs with it.
- The clipboard, when you run that command.
- On a Mac, the system's own dictionary, when a meaning is looked up. The plugin asks it through `osascript`, which is part of macOS. Nothing is sent.
- [The microphone](languages.md#speak-instead-of-typing), an optional program that is not part of this download. The plugin looks for *Library/Application Support/Custom SRS/sentence-ear* in your home folder and runs it if it is there. It writes down what you say in a sentence session. It uses **the microphone**, only with the microphone switched on in the session (off by default, and without this program there is no button for it), and the speech is recognised on the Mac. If macOS does not have the language's speech model yet, it downloads it from Apple.
- Files you pick or drop yourself.

## Uninstalling

Your canvases and notes stay as they are. Delete `.srs/` as well if you do not want to keep your history.
