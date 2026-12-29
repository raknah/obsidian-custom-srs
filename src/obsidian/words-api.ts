/**
 * What other plugins may ask about the words you meet (reading workflow, section 14): `plugin.words`. A word is one
 * note with the meaning, the sentence it was met in and how you understand it; Learn asks for it from the same day.
 */
import { Notice, Platform, type TFile } from 'obsidian';
import type CanvasSrsPlugin from './main.ts';
import { dictionaryEntry } from '../core/new-word.ts';
import { ipaFromHtml, wiktionaryPage } from '../core/media.ts';
import { lookUp, wikipedia } from '../core/look-up.ts';
import { addEnglish, mergeIntoNote } from '../core/note-text.ts';
import { addOwnSentence, mergeOwn, setMeaning, setReading, wordKey, type OwnDraft } from '../core/own-words.ts';
import { readEntry } from '../core/word-meaning.ts';
import { WORDS_VERSION, type Had, type Keeping, type Meaning, type Words } from '../core/words.ts';
import { obsidianHttp, within, type LanguageCards } from './language.ts';
import { WordDetailsModal } from './word-details.ts';

declare const require: { (n: 'fs'): typeof import('fs'); (n: 'child_process'): typeof import('child_process') };
const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Asks a program for one word: on its input, since a command line can be read by any other program. Null: no answer, or none in time. */
export function askProgram(path: string, args: string[], word: string, ms: number): Promise<string | null> {
  return new Promise((done) => {
    const p = require('child_process').spawn(path, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const late = window.setTimeout(() => { p.kill('SIGKILL'); done(null); }, ms);
    const end = (x: string | null): void => { window.clearTimeout(late); done(x); };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => { out += d; });
    p.stdin.on('error', () => {}); // it has gone: `close` says so
    p.on('error', () => end(null));
    p.on('close', () => { try { const e = (JSON.parse(out) as { entry?: unknown }).entry; end(typeof e === 'string' ? e : null); } catch { end(null); } });
    p.stdin.end(`${flat(word)}\n`);
  });
}
/** Runs scripts, and is part of every Mac: nothing has to be installed. */
const OSASCRIPT = '/usr/bin/osascript';
/** Reads a word from its input and gives its entry in the dictionary of macOS, the text the Dictionary app shows. */
export const ASK_DICTIONARY = `ObjC.import('CoreServices');
function run() {
  const word = $.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding).stringByTrimmingCharactersInSet($.NSCharacterSet.whitespaceAndNewlineCharacterSet);
  const entry = ObjC.deepUnwrap(ObjC.castRefToObject($.DCSCopyTextDefinition(null, word, $.CFRangeMake(0, word.length))));
  return JSON.stringify({ entry: entry || null });
}`;
/** This is a Mac, so its dictionary can be asked. */
export function hasMacDictionary(): boolean {
  try { return Platform.isMacOS && !Platform.isMobile && require('fs').existsSync(OSASCRIPT); } catch { return false; }
}
/** The Mac's own dictionary. */
export async function askMac(word: string): Promise<string | null> {
  return hasMacDictionary() ? askProgram(OSASCRIPT, ['-l', 'JavaScript', '-e', ASK_DICTIONARY], word, 3000).catch(() => null) : null;
}

/** What you changed in the window for details; what is left out stays. `value` null: the word of that language goes out of the properties. */
export interface WordChange { meaning?: string; reading?: string; pos?: string; set?: string;
  words: Record<string, { value: string | string[] | null; ipa: string; example?: { text: string; english: string; credit: string } }> }

/** What you kept, for taking it back: `after` is the note as this left it. */
interface Kept { file: TFile; after: string }

export class WordDesk implements Words {
  readonly version = WORDS_VERSION;
  private readonly plugin: CanvasSrsPlugin;
  private readonly mac: (word: string) => Promise<string | null>;
  private readonly kept = new Set<Kept>();
  /** One change at a time: a key pressed twice is one word. */
  private last: Promise<unknown> = Promise.resolve();
  constructor(plugin: CanvasSrsPlugin, mac = askMac) { this.plugin = plugin; this.mac = mac; }

  private inTurn<T>(f: () => Promise<T>): Promise<T> { const p = this.last.then(f, f); this.last = p.catch(() => {}); return p; }
  private cards(): LanguageCards {
    const lc = this.plugin.languages, off = this.plugin.engine?.readOnly;
    if (!lc || !this.plugin.engine) throw new Error('Custom SRS has not started');
    if (off) throw new Error(`Custom SRS is read only: ${off}`);
    return lc;
  }

  async look(word: string): Promise<Meaning | null> {
    const w = flat(word), { base: { code, name }, sources } = this.plugin.vocabSettings(), english = code === 'en';
    if (!w) return null;
    return lookUp(w, {
      mac: async (x) => { const entry = english ? await this.mac(x) : null; return entry ? readEntry(entry, x) : null; },
      wiktionary: (x) => this.wiktionary(x, code, name),
      wikipedia: (x) => within(wikipedia(obsidianHttp, x, code), 12),
    }, sources, english);
  }

  private async wiktionary(asked: string, code: string, name: string): Promise<Meaning | null> {
    const ask = (w: string) => within(dictionaryEntry(obsidianHttp, w, code), 12), low = asked.toLowerCase();
    let word = asked, d = await ask(word);
    if (!d && low !== asked) d = await ask(word = low); // the first word of a sentence
    const root = d?.isForm ? d.lemmas[0] : undefined, of = root ? await ask(root) : null;
    if (of?.meanings.length) { word = root!; d = of; }
    if (!d?.meanings.length) return null;
    const page = await within(wiktionaryPage(obsidianHttp, word), 12).catch(() => null);
    return { word, pos: d.kinds.find((k) => k !== 'other' && k !== 'function') ?? '', ipa: (page && ipaFromHtml(page, name)) || '', senses: d.meanings.slice(0, 3), source: 'wiktionary' };
  }

  have(word: string): Had | null {
    const c = this.plugin.languages?.ownOf(flat(word))?.concept;
    return c?.own ? { path: c.path, word: c.headwords[c.own.code]?.[0] ?? word, meaning: c.own.meaning, reading: c.own.reading } : null;
  }

  keep(w: Keeping): ReturnType<Words['keep']> { return this.inTurn(() => this.put(w)); }
  private async put(w: Keeping): ReturnType<Words['keep']> {
    const lc = this.cards(), app = this.plugin.app, { code, name } = this.plugin.vocabSettings().base;
    const word = flat(w.meaning.word), sense = (w.meaning.senses[w.sense] ?? '').trim();
    if (!word || !sense) throw new Error('there is no meaning to keep');
    const has = lc.ownOf(word)?.concept, listed = lc.entryOf(word), reading = w.reading?.trim();
    const draft: OwnDraft = {
      word, set: w.set ?? listed?.group ?? '', pos: w.meaning.pos, ipa: w.meaning.ipa, meaning: w.meaning.from ? `(from ${w.meaning.from}) ${sense}` : sense,
      near: listed?.near ?? [], sentences: [], meant: '', ...(reading ? { reading } : {}), ...(w.sentence ? { read: w.sentence } : {}),
    };
    let was: string | null = null, path = has?.path ?? '';
    if (has?.own) {
      const { meaning, sentences } = has.own, line = w.sentence && !sentences.some((s) => flat(s.text) === flat(w.sentence!.text)) ? w.sentence : null;
      await lc.editNote(path, (t) => {
        was = t;
        if (!meaning && !sentences.length) return mergeOwn(t, draft, code, name); // only its name is there
        const u = line ? addOwnSentence(t, line.text, false, code, name, line.reference) : t;
        return reading ? setReading(u, reading, code, name) : u;
      });
      await lc.take(path);
    } else path = await lc.makeOwnNote(draft, (t) => { was = t; });

    const events = [...(wordKey(word) in (lc.state().known[code] ?? {}) ? await lc.setKnown(word, false) : [])].map((e) => e.id), first = !Object.keys(lc.state().read).length;
    events.push(...(await lc.readWord(path)).events.map((e) => e.id));
    if (first) await this.switchOn(name);
    lc.settleSoon();
    const file = app.vault.getFileByPath(path);
    if (!file) throw new Error('its note is no longer there');
    const mine: Kept = { file, after: await app.vault.read(file) }, before = was as string | null;
    this.kept.add(mine);
    let done: Promise<void> | null = null;
    return { path, isNew: before === null, undo: () => (done ??= this.inTurn(() => this.takeBack(word, mine, before, events))) };
  }

  /** The first word you keep: without this it would wait where you never sees it. Your settings stay if you have the language on. */
  private async switchOn(name: string): Promise<void> {
    const p = this.plugin, study = p.vocabSettings().study;
    if (study.on) return;
    p.data.vocab = { ...p.data.vocab, study: { ...study, on: true, list: false } };
    await p.saveSettings();
    p.languages?.readAgainSoon();
    new Notice(`${name} words are switched on in Custom SRS: Learn asks for the words you keep. The word list stays off (Settings > Custom SRS > Languages).`, 10000);
  }

  private async takeBack(word: string, k: Kept, before: string | null, events: string[]): Promise<void> {
    const lc = this.cards(), vault = this.plugin.app.vault, path = k.file.path, st = lc.state(), card = `${st.paths[path]}:${this.plugin.vocabSettings().base.code}:`;
    // Its meeting would be undone, and with it the word would leave Learn.
    if (events.length && Object.entries(st.reviews).some(([c, r]) => c.startsWith(card) && r.length)) throw new Error('you have answered it in Learn since');
    this.kept.delete(k);
    if (events.length) await lc.undo(events);
    const now = vault.getAbstractFileByPath(path) === k.file ? await vault.read(k.file) : null;
    if (now === null) return; // you have thrown it away yourself
    if (now !== k.after) new Notice(`${word}: you have changed its note since, so it stays. Learn does not ask for it.`, 8000);
    else if (before === null) { await this.plugin.app.fileManager.trashFile(k.file); lc.deleted(path); } else { await lc.editNote(path, () => before); await lc.take(path); }
    lc.settleSoon();
    this.plugin.refresh();
  }

  reading(path: string, text: string): Promise<void> {
    return this.inTurn(async () => {
      const lc = this.cards(), { code, name } = this.plugin.vocabSettings().base;
      let was = '', now = '';
      await lc.editNote(path, (t) => (now = setReading(was = t, text, code, name)));
      for (const k of this.kept) if (k.file.path === path && k.after === was) k.after = now;
      await lc.take(path);
      this.plugin.refresh();
    });
  }

  details(path: string): void { new WordDetailsModal(this.plugin.app, this.plugin, path).open(); }

  /** From that window. Taken back with Cmd+Z the note stays, since you have worked on it. */
  change(path: string, c: WordChange): Promise<void> {
    return this.inTurn(async () => {
      const lc = this.cards(), s = this.plugin.vocabSettings(), { code, name } = s.base, words = Object.entries(c.words), app = this.plugin.app;
      const file = app.vault.getFileByPath(path);
      if (!file || !lc.allConcepts().some((x) => x.path === path && x.own)) throw new Error('its note is no longer there');
      const given = <T>(f: (w: WordChange['words'][string]) => T): Record<string, T> => Object.fromEntries(words.filter(([, w]) => w.value !== null).map(([l, w]) => [l, f(w)]));
      await lc.editNote(path, (t) => {
        let u = c.meaning ? setMeaning(t, c.meaning, code, name) : t;
        if (c.reading !== undefined) u = setReading(u, c.reading, code, name);
        const headwords = given((w) => [w.value].flat().join(' | '));
        if (!Object.keys(headwords).length) return u;
        u = mergeIntoNote(u, { english: '', headwords, ipa: given((w) => w.ipa), sentences: given((w) => (w.example ? [w.example.text] : [])) }, s.languages, code, s.memoryHeading);
        for (const l of s.languages) { const x = c.words[l.code]?.example; if (x?.english) u = addEnglish(u, l, (y) => (y === x.text ? { text: x.english, machine: false } : null)).text; }
        return u;
      });
      if (words.length || c.pos !== undefined || c.set !== undefined) await app.fileManager.processFrontMatter(file, (m: Record<string, unknown>) => {
        const put = (key: string, v: unknown): void => { if (v) m[key] = v; else delete m[key]; };
        if (c.pos !== undefined) put('pos', c.pos);
        if (c.set !== undefined) put(`${code}-set`, c.set);
        for (const [l, w] of words) put(l, w.value);
        const credits = words.map(([, w]) => w.example?.credit).filter(Boolean), old = [m['media-credits'] ?? []].flat();
        if (credits.length) m['media-credits'] = [...new Set([...old, ...credits])];
      });
      await lc.take(path);
      lc.settleSoon();
      this.plugin.refresh();
    });
  }
}
