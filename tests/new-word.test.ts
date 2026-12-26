// The new-word maker and frequency lists: naming, translation tables, forms and ranks, templates,
// merging into a note that exists. No network: servers are stubs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VOCAB, gapSentence, parseConcept, type VocabSettings } from '../src/core/vocab.ts';
import { BUILT_IN_TEMPLATE, conceptNote, mergeIntoNote, sentenceNotePath, setPronunciation, templateLacks } from '../src/core/note-text.ts';
import { articleFor, dictionaryEntry, findExamples, lookUp, nameWord, plainEnglish, proposeWord, translationsFromHtml } from '../src/core/new-word.ts';
import { findPictures, findPicturesOpenverse } from '../src/core/media.ts';
import { listModels, translate, translateMany, type Http, type HttpRequest } from '../src/core/sentences.ts';
import { guessColumns, planImport, readJson } from '../src/core/importers.ts';
import { identify, languageToday, replayLanguage, type KnownConcept } from '../src/core/language.ts';
import type { SrsEvent } from '../src/core/log.ts';

const EL = { code: 'el', name: 'Greek', dir: 'ltr' as const, now: true }, DE = { code: 'de', name: 'German', dir: 'ltr' as const, now: true };
const S: VocabSettings = { ...DEFAULT_VOCAB, languages: [EL, DE] };
const json = (j: unknown, status = 200) => ({ status, json: j, text: JSON.stringify(j) });
const stub = (f: (r: HttpRequest) => ReturnType<typeof json> | undefined) => { const seen: HttpRequest[] = []; const http: Http = async (r) => { seen.push(r); return f(r) ?? json(null, 404); }; return { http, seen }; };

test('your layout is the default: languages/vocabulary, languages/media, languages/greek', () => {
  assert.equal(DEFAULT_VOCAB.conceptFolder, 'languages/vocabulary');
  assert.equal(DEFAULT_VOCAB.mediaFolder, 'languages/media');
  assert.equal(sentenceNotePath(DEFAULT_VOCAB.sentenceNote, EL), 'languages/greek/greek-sentences.md');
  assert.equal(sentenceNotePath('Languages/{name} sentences.md', EL), 'Languages/Greek sentences.md', 'a path he set before still works');
});

test('a list row becomes a note with variants, forms, rank and key forms, and reads back the same', () => {
  const t = readJson(JSON.stringify([{ english: 'the', pos: 'function', el: 'ο, η, το', 'el-ipa': 'o', 'el-forms': 'τον | την', 'el-rank': 1, 'el-notes': 'ο, η, το', 'el-sentences': ['Βλέπω τον άντρα.'], meanings: 'the (definite article)', ipa_source: 'rule' },
    { english: 'not', el: 'δεν | δε', 'el-rank': 5 }]));
  const p = planImport(t, guessColumns(t.headers, [EL]), new Set());
  const text = conceptNote(p.notes[0].draft, [EL]);
  assert.match(text, /^el: \["ο, η, το"\]$/m, 'a comma in a plain value would be read as three words');
  assert.match(text, /^el-forms: \[τον, την\]$/m);
  assert.match(text, /^el-rank: 1$/m);
  assert.doesNotMatch(text, /rule|undefined/);
  const r = parseConcept('x.md', text, { cards: 'vocab', pos: 'function', el: ['ο, η, το'], 'el-forms': ['τον', 'την'], 'el-rank': 1 }, S);
  assert.deepEqual(r.concept!.headwords.el, ['ο, η, το']);
  assert.equal(r.concept!.rank.el, 1);
  assert.equal(r.concept!.sections.el.notes, 'ο, η, το');
  assert.equal(r.concept!.sections.el.ipa, 'o');
  assert.equal(r.concept!.base, 'the\n\nthe (definite article)');
  assert.equal(r.cards[0].gap, 'Βλέπω […] άντρα.');
  assert.match(conceptNote(p.notes[1].draft, [EL]), /^el: \[δεν, δε\]$/m);
});

test('a section with only a note keeps it, and IPA added later goes above it', () => {
  const t = conceptNote({ english: 'time', headwords: { el: 'η φορά' }, notes: { el: 'η φορά, οι φορές' } }, [EL]);
  const r = parseConcept('x.md', t, { cards: 'vocab', el: 'η φορά' }, S).concept!;
  assert.equal(r.sections.el.notes, 'η φορά, οι φορές');
  const u = parseConcept('x.md', setPronunciation(t, EL, 'foˈɾa', []), { cards: 'vocab', el: 'η φορά' }, S).concept!;
  assert.equal(u.sections.el.ipa, 'foˈɾa');
  assert.equal(u.sections.el.notes, 'η φορά, οι φορές');
});

test('Learn offers your own words first, then the most frequent', () => {
  const k = (id: string, path: string, rank?: number): KnownConcept => ({ id, cards: [], concept: { path, headwords: { el: ['x'] }, forms: {}, rank: rank ? { el: rank } : {}, pictures: [], sounds: [], memory: '', sections: {}, base: '', pos: null, isFunction: false } });
  const words = [k('1', 'a.md', 900), k('2', 'z.md', 2), k('3', 'm.md')];
  const next = (s: typeof S) => languageToday(replayLanguage([]), words, s, '2026-12-22').next.el.map((x) => x.concept);
  assert.deepEqual(next(S), ['3', '2'], 'the DEFAULT sets are his own words and the most frequent 500: rank 900 waits');
  assert.deepEqual(next({ ...S, sets: { el: [{ id: 'all', name: 'All words', kind: 'all', on: true }] } }), ['3', '2', '1']);
  assert.deepEqual(next({ ...S, sets: { el: [{ id: 'all', name: 'All words', kind: 'all', on: false }] } }), [], 'nothing ticked, nothing new');
});

test('three thousand new notes are identified at once, quickly, and only once', () => {
  const found = Array.from({ length: 3000 }, (_, i) => ({ path: `v/${i}.md`, headwords: { el: [`w${i}`] } }));
  const t0 = performance.now();
  const acts = identify(replayLanguage([]), found);
  assert.equal(acts.filter((a) => a.kind === 'seen').length, 3000);
  const st = replayLanguage(found.map((f, i): SrsEvent => ({ v: 1, id: String(i).padStart(26, '0'), ts: '2026-12-22T09:00:00+02:00', dev: 't', type: 'concept.seen', unit: { kind: 'concept', id: `C${i}` }, data: f as unknown as Record<string, unknown> })));
  assert.deepEqual(identify(st, found), []);
  assert.ok(performance.now() - t0 < 2000);
});

test('the English in a note is stripped to one plain word for searches and translation', () => {
  for (const [a, b] of [['time (occasion)', 'time'], ['hour, time', 'hour'], ['to know (be acquainted)', 'to know'], ['apple\n\napple; fruit', 'apple'], ['(x)', '(x)']]) assert.equal(plainEnglish(a), b);
});

// ---- the maker ------------------------------------------------------------------------------------

const DEF = (pos: string, defs: string[]) => [{ partOfSpeech: pos, language: 'Greek', definitions: defs.map((definition) => ({ definition })) }];
const FORM = '<span class="form-of-definition">plural of <span class="form-of-definition-link"><i><a href="x" title="μήλο">μήλο</a></i></span></span>';
const row = (l: string, code: string, ws: string[]) => `<li>${l}: ${ws.map((w) => `<span class="Grek" lang="${code}"><a>${w}</a></span> (<span lang="${code}-Latn" class="tr Latn">x</span>)`).join(', ')}</li>`;
const APPLE = `<h2 id="English"></h2><h3 id="Noun"></h3>${row('Greek', 'el', ['μήλο'])}${row('German', 'de', ['Apfel'])}<h3 id="Verb"></h3>${row('Greek', 'el', ['λάθος'])}`;

function world(over: Partial<{ deepl: Record<string, string>; llm: string | null; page: string }> = {}) {
  return stub((r) => {
    const u = decodeURIComponent(r.url);
    if (u.includes('/page/definition/μήλα')) return json({ el: DEF('Noun', ['<a>dodgeball</a>', FORM]) });
    if (u.includes('/page/definition/μήλο')) return json({ el: DEF('Noun', ['<a>apple</a>']) });
    if (u.includes('wiktionary.org/w/api.php')) {
      if (u.includes('page=apple')) return json({ parse: { text: over.page ?? APPLE } });
      if (u.includes('page=μήλο')) return json({ parse: { text: '<h2 id="Greek"></h2><span class="IPA">/ˈmi.lo/</span>' } });
      return json({ error: 1 });
    }
    if (u.includes('/chat/completions')) return over.llm === null ? json({}, 500) : json({ choices: [{ message: { content: over.llm ?? '{"english":"apple","kind":"noun","pictures":["red apple","apple tree","eating apple"]}' } }] });
    if (u.includes('/v2/usage')) return json({ character_count: 0, character_limit: 500000 });
    if (u.includes('/v2/translate')) { const b = JSON.parse(r.body!) as { text: string[]; target_lang: string }; return json({ translations: b.text.map((t) => ({ text: (over.deepl ?? { EL: 'το μήλο', DE: 'der Apfel' })[b.target_lang] ?? t })) }); }
    if (u.includes('tatoeba')) return json({ results: [{ id: 7, text: 'Μήλο.', license: 'CC BY 2.0 FR', user: { username: 'z' } }, { id: 8, text: 'Θέλει ένα μήλο.', license: 'CC BY 2.0 FR', user: { username: 'Zeus' } }] });
    return undefined;
  });
}
const cfg = (key = 'k:fx') => ({ languages: [EL, DE], base: { code: 'en', name: 'English' }, naming: { endpoint: 'http://l', model: 'm' }, translate: { deeplKey: key, stopAt: 0.95, llm: { endpoint: 'http://l', model: 'm' } } });

test('a form you met becomes a card for its dictionary word, with its article, in every language', async () => {
  const { http, seen } = world();
  const p = await lookUp(http, cfg(), 'μήλα', EL);
  assert.equal(p.lemma, 'μήλο');
  assert.equal(p.english, 'apple');
  assert.equal(p.kind, 'noun');
  assert.deepEqual(p.meanings, ['apple']);
  const el = p.words[0], de = p.words[1];
  assert.deepEqual([el.word, el.source, el.confirmed, el.ipa], ['το μήλο', 'typed', true, 'ˈmi.lo']);
  assert.deepEqual([de.word, de.source, de.confirmed], ['der Apfel', 'deepl', true]);
  assert.equal(el.examples[0].text, 'Θέλει ένα μήλο.', 'a real sentence before a bare word');
  assert.match(el.examples[0].credit, /Zeus, CC BY 2\.0 FR, https:\/\/tatoeba\.org\/sentences\/show\/8/);
  assert.deepEqual(p.notes, []);
  assert.ok(!seen.some((r) => /\.(ogg|mp3|wav)|LL-Q|audio/i.test(decodeURIComponent(r.url))), 'no sound is looked for');
  const out = seen.filter((r) => r.url.includes('deepl')).map((r) => r.body ?? '').join(' ');
  assert.match(out, /the apple/);
});

test('verbs come from the dictionary, not from a translator that inflects them', async () => {
  const page = `<h2 id="English"></h2><h3 id="Noun"></h3>${row('Greek', 'el', ['τρέξιμο'])}<h3 id="Verb"></h3>${row('Greek', 'el', ['τρέχω', 'ρέω'])}`;
  const { http } = stub((r) => { const u = decodeURIComponent(r.url);
    if (u.includes('page=run/translations')) return json({ parse: { text: page } });
    if (u.includes('page=run')) return json({ parse: { text: '<a href="/wiki/run/translations#Verb">see</a>' } });
    if (u.includes('/chat/')) return json({ choices: [{ message: { content: '{"english":"to run","kind":"verb","pictures":["runner"]}' } }] });
    if (u.includes('/v2/translate')) return json({ translations: [{ text: 'να τρέξω' }] });
    return undefined; });
  const p = await lookUp(http, { ...cfg(), languages: [EL] }, 'to run', cfg().base);
  assert.deepEqual([p.words[0].word, p.words[0].source, p.words[0].options], ['τρέχω', 'wiktionary', ['ρέω']]);
});

test('each service may be missing: the rest still answers and says what is missing', async () => {
  const a = await lookUp(world({ llm: null }).http, cfg(), 'μήλο', EL);
  assert.equal(a.english, 'apple');
  assert.equal(a.words[1].word, 'der Apfel');
  assert.match(a.notes.join(' '), /Local model/);
  const b = await lookUp(async () => { throw new Error('offline'); }, cfg(), 'μήλο', EL);
  assert.equal(b.words[0].word, 'μήλο');
  assert.equal(b.words[1].word, '');
  assert.ok(b.notes.length);
  // The local model's invented noun gives way to the dictionary's.
  const w = world().http;
  const invents: Http = async (r) => (r.url.includes('/chat/') && !r.body!.includes('name vocabulary') ? json({ choices: [{ message: { content: 'die Apfels' } }] }) : w(r));
  const c = await lookUp(invents, cfg(''), 'μήλο', EL);
  assert.deepEqual([c.words[1].word, c.words[1].source], ['Apfel', 'wiktionary']);
});

test('naming: strict JSON first, a plain request when the server refuses it, a verb always starts with "to"', async () => {
  const bodies: Record<string, unknown>[] = [];
  const http: Http = async (r) => { const b = JSON.parse(r.body!) as Record<string, unknown>; bodies.push(b); return b.response_format ? json({ error: 'no' }, 400) : json({ choices: [{ message: { content: 'Sure: {"english":"run","kind":"verb","pictures":["runner","runner",3]}' } }] }); };
  assert.deepEqual(await nameWord(http, { endpoint: 'http://l', model: 'm' }, 'τρέχω', 'Greek', []), { english: 'to run', kind: 'verb', pictures: ['runner'] });
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].reasoning_effort, 'none');
  await assert.rejects(nameWord(async () => json({ choices: [{ message: { content: 'no idea' } }] }), { endpoint: 'x', model: '' }, 'x', 'Greek', []));
});

test('translation tables: this language, this kind of word, no transliterations', () => {
  assert.deepEqual(translationsFromHtml(APPLE, EL, 'noun'), ['μήλο']);
  assert.deepEqual(translationsFromHtml(APPLE, EL, 'verb'), ['λάθος']);
  assert.deepEqual(translationsFromHtml(APPLE, { code: 'fr', name: 'French' }), []);
});

test('dictionary entry and examples survive odd answers', async () => {
  assert.equal(await dictionaryEntry(async () => json({ el: 'x' }), 'a', 'el'), null);
  assert.equal(await dictionaryEntry(async () => json(null, 404), 'a', 'el'), null);
  assert.deepEqual(await findExamples(async () => json(null), 'a', EL), []);
  assert.deepEqual(await findExamples(async () => { throw new Error('not asked'); }, 'a', { code: 'xx' }), [], 'no ISO code: not asked');
});

test('the add-word window: the dictionary answers alone, nothing waits for the local model', async () => {
  const { http, seen } = world();
  const p = await lookUp(http, { ...cfg(''), languages: [EL], naming: null }, 'μήλο', EL);
  assert.deepEqual([p.english, p.kind, p.inDictionary, p.words.length], ['apple', 'noun', true, 1]);
  assert.ok(!seen.some((r) => r.url.includes('/chat/')), 'the model was not asked');
});

test('the article comes from the dictionary when its gender is certain, and never for a plural-only noun', async () => {
  const page = (line: string) => `<h2 id="German"></h2><h3 id="Noun"></h3><p>${line}</p><ol><li>x</li></ol>`;
  const http = (line: string): Http => async (r) => (r.url.includes('action=parse') ? json({ parse: { text: page(line) } }) : json(null, 404));
  const at = async (line: string) => (await proposeWord(http(line), { base: cfg().base, translate: cfg('').translate }, { english: 'x', kind: 'noun', page: null, typed: 'Wort' }, DE)).word;
  assert.equal(await at('<abbr title="neuter gender">n</abbr>'), 'das Wort');
  assert.equal(await at('<abbr title="neuter gender">n</abbr> <abbr title="masculine gender">m</abbr>'), 'Wort', 'two genders: his to choose');
  assert.equal(await at('<abbr title="neuter gender">n</abbr> <abbr title="plural number">pl</abbr>'), 'Wort');
  assert.equal(articleFor('fr', 'feminine'), '');
});

test('examples bring their English, and those with English are asked for first', async () => {
  const asked: (string | null)[] = [];
  const http: Http = async (r) => { const to = new URL(r.url).searchParams.get('to'); asked.push(to); return json({ results: to ? [{ id: 1, text: 'Das ist ein Turm.', translations: [[], [{ lang: 'fra', text: 'x' }, { lang: 'eng', text: 'This is a tower.' }]] }] : [] }); };
  assert.equal((await findExamples(http, 'Turm', DE))[0].english, 'This is a tower.');
  assert.deepEqual(asked, ['eng']);
  const none: Http = async (r) => json({ results: new URL(r.url).searchParams.get('to') ? [] : [{ id: 2, text: 'Nur so ein Turm.' }] });
  assert.deepEqual(Object.keys((await findExamples(none, 'Turm', DE))[0]), ['text', 'credit'], 'one without English is better than none');
});

// ---- pictures and batches ------------------------------------------------------------------------------

test('pictures: Wikipedia leads first, a scene with no match is shortened, and Openverse says its limit', async () => {
  const file = (t: string) => ({ title: `File:${t}`, imageinfo: [{ url: `https://u/${t}`, thumburl: `https://t/${t}`, descriptionurl: 'https://p', extmetadata: {} }] });
  const asked: string[] = [];
  const http: Http = async (r) => {
    const q = new URL(r.url).searchParams;
    if (r.url.includes('wikipedia')) return json({ query: { pages: [{ index: 2, pageimage: 'Logo.svg' }, { index: 1, pageimage: 'Red_apple.jpg' }] } });
    if (q.get('titles')) return json({ query: { pages: [file('Red apple.jpg')] } });
    asked.push(q.get('gsrsearch')!);
    return json(asked.length < 3 ? {} : { query: { pages: [file('runner.jpg'), file('Red apple.jpg')] } });
  };
  const p = await findPictures(http, 'person running on track');
  assert.deepEqual(p.map((x) => x.title), ['Red apple.jpg', 'runner.jpg']);
  assert.deepEqual(asked, ['person running on track filetype:bitmap', 'person running on filetype:bitmap', 'person running filetype:bitmap']);
  await assert.rejects(findPicturesOpenverse(async () => json(null, 429), 'x'), /few searches a day/);
});

test('many words go to DeepL fifty at a time, one usage check; without a key each goes to the local model', async () => {
  const { http, seen } = world();
  const texts = Array.from({ length: 120 }, (_, i) => `w${i}`);
  const r = await translateMany(http, cfg().translate, texts, cfg().base, DE);
  assert.equal(r.length, 120);
  assert.equal(seen.filter((x) => x.url.includes('/translate')).length, 3);
  assert.equal(seen.filter((x) => x.url.includes('/usage')).length, 1);
  const l = await translateMany(async () => json({ choices: [{ message: { content: 'x' } }] }), cfg('').translate, ['a', 'b'], cfg().base, DE);
  assert.deepEqual(l.map((x) => x.service), ['local', 'local']);
  let body = '';
  await translate(async (q) => { body = q.body!; return json({ choices: [{ message: { content: 'x' } }] }); }, cfg('').translate, 'a', cfg().base, DE);
  assert.match(body, /"reasoning_effort":"none"/, 'no minute of thinking for one word');
  assert.deepEqual(await listModels(async () => json({ data: [{ id: 'a' }, { id: 'text-embedding-x' }] }), 'http://l/'), ['a']);
});

// ---- templates and merging ---------------------------------------------------------------------------------

test('a template keeps its own text and commands; words put into it can never become commands', () => {
  const T = `${BUILT_IN_TEMPLATE}\nMet on <% tp.date.now() %>\n`;
  const t = conceptNote({ english: 'apple <% evil() %>', headwords: { el: 'το μήλο <%* x %>' }, sentences: { el: ['$& {{english}} <%'] } }, [EL], 'cards', 'en', 'Memory', T);
  assert.equal(t.match(/<%/g)!.length, 1);
  assert.match(t, /Met on <% tp\.date\.now\(\) %>/);
  assert.match(t, /- \$& \{\{english\}\}/, 'filled text is not filled again');
  assert.deepEqual(templateLacks(T), []);
  assert.deepEqual(templateLacks('# {{english}}'), ['frontmatter', 'pictures', 'languages']);
});

test('adding to a note that exists: only what it lacks, nothing of your changed, twice is the same as once', () => {
  const his = conceptNote({ english: 'apple', headwords: { el: 'το μήλο' }, ipa: { el: 'mine' }, sentences: { el: ['Δικό μου.'] }, memory: 'The tree at home.' }, [EL]);
  const d = { english: 'apple', headwords: { el: 'το μήλο', de: 'der Apfel' }, ipa: { el: 'other', de: 'ˈapfl̩' }, sentences: { el: ['Θέλει ένα μήλο.'], de: ['Ein Apfel fällt.'] }, pictures: ['a.jpg'] };
  const t = mergeIntoNote(his, d, [EL, DE]);
  const c = parseConcept('x.md', t, { cards: 'vocab', el: 'το μήλο', de: 'der Apfel' }, S).concept!;
  assert.equal(c.sections.el.ipa, 'mine');
  assert.deepEqual(c.sections.el.sentences, ['Δικό μου.', 'Θέλει ένα μήλο.']);
  assert.equal(c.sections.de.ipa, 'ˈapfl̩');
  assert.deepEqual(c.sections.de.sentences, ['Ein Apfel fällt.']);
  assert.deepEqual(c.pictures, ['a.jpg']);
  assert.equal(c.memory, 'The tree at home.');
  assert.equal(mergeIntoNote(t, d, [EL, DE]), t);
});

test('a gap is found by a listed form', () => {
  assert.equal(gapSentence('Τρώμε μήλα.', ['το μήλο'], ['μήλα'], 'el'), 'Τρώμε […].');
});

test("no dialog declares a field Obsidian's Modal already uses (isOpen: the dialog then never opens)", async () => {
  const { existsSync, readFileSync, readdirSync } = await import('node:fs');
  const taken = /^\s+(?:private |protected |public |readonly |static )*(app|scope|containerEl|modalEl|bgEl|titleEl|headerEl|contentEl|isOpen|win|selection|shouldRestoreSelection|shouldAnimateOpen|isAnimated|dimBackground|bgOpacity|hasInitialInputFocus)\s*[:=]/;
  for (const d of ['src/obsidian', 'src/canvas-tools', 'src/theme-settings'].filter((x) => existsSync(new URL(`../${x}/`, import.meta.url)))) for (const f of readdirSync(new URL(`../${d}/`, import.meta.url))) {
    const t = readFileSync(new URL(`../${d}/${f}`, import.meta.url), 'utf-8');
    for (const m of t.matchAll(/^(?:export )?class (\w+) extends (?:Modal|SuggestModal|FuzzySuggestModal)\b[\s\S]*?^\}/gm)) {
      const bad = m[0].split('\n').filter((l) => /^  \S/.test(l) && taken.test(l));
      assert.deepEqual(bad, [], `${f} ${m[1]}`);
    }
  }
});

test('a noun without its article: the gender of the headword line is given, not that of a related word', async () => {
  const { genderFromHtml } = await import('../src/core/media.ts');
  const g = (x: string) => `<span class="gender"><abbr title="${x} gender">x</abbr></span>`;
  const page = `<h2 id="Dutch">Dutch</h2><h3 id="Noun">Noun</h3><p>x ${g('neuter')}</p><ol><li>a</li></ol><h2 id="Greek">Greek</h2><h3 id="Etymology">E</h3>${g('neuter')}<h3 id="Noun_2">Noun</h3><p>σκαντζόχοιρος ${g('masculine')}</p><ol><li>hedgehog</li></ol><h4 id="Synonyms">S</h4>${g('feminine')}<h2 id="Latin">Latin</h2>`;
  assert.equal(genderFromHtml(page, 'Greek'), 'masculine');
  assert.equal(genderFromHtml(page, 'Latin'), '');
  assert.equal(genderFromHtml(page, 'German'), '');
});

test('pictures of a thing are first searched by its own name, an action by the ideas of the model', async () => {
  const p = await lookUp(world().http, cfg(), 'μήλο', EL);
  assert.deepEqual(p.pictures, ['apple', 'red apple', 'apple tree', 'eating apple']);
});

test('a Commons picture is saved in its medium size, with that file\'s extension; without one, the original', async () => {
  const { findPicturesCommons } = await import('../src/core/media.ts');
  const page = (title: string, more: object) => ({ title, imageinfo: [{ url: `https://upload/${title}`, thumburl: 'https://thumb/500px', descriptionurl: 'https://p', extmetadata: {}, ...more }] });
  const http: Http = async () => ({ status: 200, text: '', json: { query: { pages: [page('File:a.tif', { responsiveUrls: { 2: 'https://thumb/960px-a.tif.jpg?utm=1' } }), page('File:b.png', {})] } } });
  const [a, b] = await findPicturesCommons(http, 'x');
  assert.deepEqual([a.medium, a.ext], ['https://thumb/960px-a.tif.jpg?utm=1', 'jpg']);
  assert.deepEqual([b.medium, b.ext], [undefined, 'png']);
});

test('the article of the local model is never used when a dictionary has the word; the article of DeepL is', async () => {
  const w = world().http;
  const wrong: Http = async (r) => (r.url.includes('/chat/') && !r.body!.includes('name vocabulary') ? json({ choices: [{ message: { content: 'das Apfel' } }] }) : w(r));
  const p = await lookUp(wrong, cfg(''), 'μήλο', EL);
  const de = p.words.find((x) => x.code === 'de')!;
  assert.deepEqual([de.word, de.source, de.confirmed], ['Apfel', 'local', true]);
  const d = await lookUp(world().http, cfg(), 'μήλο', EL);
  assert.equal(d.words.find((x) => x.code === 'de')!.word, 'der Apfel');
});

test('Partnerin is a word of its own, not a form of Partner; no address is asked twice', async () => {
  const { http, seen } = stub((r) => { const u = decodeURIComponent(r.url);
    if (u.endsWith('/definition/Partnerin')) return json({ de: [{ partOfSpeech: 'Noun', definitions: [{ definition: '<span>female equivalent of <span class="form-of-definition-link"><i><a href="/wiki/Partner" title="Partner">Partner</a></i></span></span>' }] }] });
    if (u.endsWith('/definition/Partner')) return json({ de: [{ partOfSpeech: 'Noun', definitions: [{ definition: 'partner, associate' }] }] });
    if (u.includes('page=Partnerin')) return json({ parse: { text: '<h2 id="German"></h2><h3 id="Noun"></h3><abbr title="feminine gender">f</abbr><ol></ol>' } });
    if (u.includes('tatoeba')) return json({ results: [{ id: 1, text: 'Sie ist meine Partnerin.', translations: [[{ lang: 'eng', text: 'She is my partner.' }]] }] });
    return undefined; });
  const p = await lookUp(http, { ...cfg(''), languages: [DE], naming: null }, 'Partnerin', DE);
  assert.deepEqual([p.lemma, p.english, p.words[0].word, p.words[0].examples[0].english], [null, 'female partner', 'die Partnerin', 'She is my partner.']);
  const gets = seen.filter((r) => r.method === 'GET').map((r) => r.url);
  assert.equal(new Set(gets).size, gets.length);
});
