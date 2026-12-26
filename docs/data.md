[Custom SRS](../README.md) › [Learning](learning.md) · [Choosing](choosing.md) · [Languages](languages.md) · [Browser](browser.md) · [Settings](settings.md) · **Your data**

# Your data

- [What it writes](#what-it-writes)
- [Sync](#sync)
- [On a phone](#on-a-phone)
- [Backups](#backups)
- [What goes online](#what-goes-online)
- [Uninstalling](#uninstalling)

## What it writes

- **Canvases**: nothing, ever.
- **Notes**: only word notes, and only when you create or change one through the plugin.
- **Your history**: a hidden folder, `.srs/`, at the root of your vault.

| File in `.srs/` | Purpose |
| --- | --- |
| `log.<device>.jsonl` | Everything you did, one line each. It is only ever added to; even an undo is a new line. |
| `state.json`, `status.json` | Rebuilt from the log at each start. Do not edit them. |
| `backup/` | Compressed copies of the log |

Settings such as folders and your DeepL key are in the plugin's own `data.json`. Keep that file out of anything you share.

## Sync

Each device writes its own log, so two devices never edit the same file. The plugin reads them all and merges them. Your sync service must include hidden folders: iCloud and Git do. **Obsidian Sync does not sync hidden folders**; if you use it, choose a visible folder in *Settings > Storage*.

If a log looks damaged or has not finished downloading, the plugin stops writing and says so.

## On a phone

You review as on the computer, by touch. The answers of each device reach the other as soon as your sync service has brought them, with no restart. *Last answer on …* at the bottom of Today says what has arrived.

- **A card may come twice** if you answer on one device before the other has synced. Both answers are kept.
- **While a computer has a history in the vault**, the phone writes only its own log and leaves decisions about new, moved or changed files to the computer.

This has been tried in tests and at phone size, not on a real phone. Please [report what breaks](../../../issues).

## Backups

One compressed copy a day: the last 7 days, and one for each of the 4 weeks before.

## What goes online

Reviewing works offline. These services are contacted only when you use the feature:

| Service | When | What is sent |
| --- | --- | --- |
| Wiktionary, Wikipedia | looking up a word | the word |
| Tatoeba | example sentences | the word |
| Wikimedia Commons, Openverse | searching for pictures or sounds | the search words |
| DeepL | translating, if you add a key | the word or sentence, and your key |
| A local model, at `127.0.0.1` unless you change it | sentences, *Find a word* | stays on your computer |

There is no account, no telemetry and no server of the author's.

## Uninstalling

Your canvases and notes stay as they are. Delete `.srs/` as well if you do not want to keep your history.
