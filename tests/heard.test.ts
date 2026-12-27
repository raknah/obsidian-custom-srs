// What you said against the sentence, by sound. The rules of a language are data, as in its course file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareHeard, saidWhole } from '../src/core/heard.ts';
import type { SoundRules } from '../src/core/course.ts';
import { existsSync, readFileSync } from 'node:fs';

const EL: SoundRules = { marks: false, doubled: true, numbers: ['δύο', 'οκτώ'], sounds: [['ς', 'σ'], ['γγν', 'γν'], ['ου', 'U'], ['αι', 'ε'], ['ει', 'ι'], ['οι', 'ι'], ['υι', 'ι'], ['η', 'ι'], ['αυ', 'aV'], ['ευ', 'eV'], ['υ', 'ι'], ['ω', 'ο'], ['γγ', 'γκ']] };
const DE: SoundRules = { marks: true, doubled: false, numbers: ['acht'], sounds: [['ß', 'ss']] };
const marked = (a: string, b: string, code = 'el', r = EL, unfinished = false) => compareHeard(a, b, code, r, unfinished).filter((x) => x.marked).map((x) => x.word);

test('heard: another word is marked, in the sentence that is right', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θέλω να το κάνεις αύριο'), ['κάνει']);
  assert.deepEqual(marked('Δεν με τρομάζεις.', 'με τρομάζεις'), ['Δεν']);
});

test('heard: the same sound, case, accents and punctuation are not', () => {
  assert.deepEqual(marked('Συγγνώμη, είσαι καλά;', 'σιγνομι ισε καλα'), []);
  assert.deepEqual(marked('Πίνω νερό.'.normalize('NFD'), 'πινω νερο'), []);
});

test('heard: figures for number words are not', () => {
  assert.deepEqual(marked('Θέλω δύο.', 'θέλω 2'), []);
  assert.deepEqual(marked('Θέλω δύο.', 'θέλω'), ['δύο']);
});

test('heard: a language where marks and doubled letters matter keeps them', () => {
  assert.deepEqual(marked('Das ist schön.', 'das ist schon', 'de', DE), ['schön']);
  assert.deepEqual(marked('Das Bett ist groß.', 'das bet ist gross', 'de', DE), ['Bett']);
});

test('heard: while you are still typing, what comes after your last right word is not marked', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θέλω το', 'el', EL, true), ['να']);
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', 'θ', 'el', EL, true), []);
});

test('heard: nothing said, nothing marked', () => {
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', ''), []);
  assert.deepEqual(marked('Θέλω να το κάνει αύριο.', ' … '), []);
});

test('heard: each word comes with its place, so that the sentence can be drawn whole', () => {
  const s = 'Πίνω, νερό.';
  assert.deepEqual(compareHeard(s, 'πίνω', 'el', EL).map((x) => s.slice(x.index, x.index + x.word.length)), ['Πίνω', 'νερό']);
});

// Your run of the microphone test, 2026-12-26: said right, written with the words cut elsewhere.
test('heard: the same sounds cut into other words are not marked, and a mistake beside them still is', () => {
  assert.deepEqual(marked('Αυτό μπορεί να είναι σημαντικό στοιχείο.', 'αυτό μπορεί να είναι σημαντικός τοιχίο'), []);
  assert.deepEqual(marked('Αυτό μπορεί να είναι σημαντικό στοιχείο.', 'αυτό πρέπει να είναι σημαντικός τοιχίο'), ['μπορεί']);
  assert.deepEqual(marked('Αυτό είναι σημαντικό στοιχείο.', 'αυτό ήταν σημαντικός τοιχίο'), ['είναι']);
  assert.deepEqual(marked('Να το.', 'νάτο'), []);
  assert.deepEqual(marked('Θέλω να το κάνεις αύριο.', 'θέλω να τα κάνεις αύριο'), ['το']);
});

// Your second run: the recogniser heard Tom and wrote it in Latin letters. The rules are those the course is made with.
test('heard: a name written in Latin letters is the name, another word is still another', () => {
  const list = (t: string) => t.split(' ').map((x) => x.split('=') as [string, string]);
  const LATIN = list('mary=μαιρη america=αμερικη th=θ ph=φ oo=ου au=αυ eu=ευ u=ου a=α b=μπ c=κ d=ντ e=ε f=φ g=γκ h=χ i=ι j=τζ k=κ l=λ m=μ n=ν o=ο p=π q=κ r=ρ s=σ t=τ v=β w=ου x=ξ y=ι z=ζ');
  const SOUNDS = list('ς=σ γγν=γν ου=U αι=ε ει=ι οι=ι υι=ι η=ι αυ=aV ευ=eV υ=ι ω=ο γγ=γκ');
  const script = new URL('../tools/greek/course.py', import.meta.url);
  if (existsSync(script)) {
    const py = readFileSync(script, 'utf8');
    for (const [name, mine] of [['LATIN', LATIN], ['SOUNDS', SOUNDS]] as const) assert.deepEqual(mine, JSON.parse(new RegExp(`^${name} = (?:LATIN \\+ )?(\\[\\[[\\s\\S]*?\\]\\])$`, 'm').exec(py)![1].replaceAll("'", '"')), `${name} is the course's`);
  }
  const r: SoundRules = { ...EL, sounds: [...LATIN, ...SOUNDS] }, m = (a: string, b: string) => marked(a, b, 'el', r);
  assert.deepEqual(m('Ο Τομ ξέρει.', 'ο Tom ξέρει'), []);
  assert.deepEqual(m('Η Μαίρη ξέρει.', 'η Mary ξέρει'), []);
  assert.deepEqual(m('Έχει πάει στην Αμερική.', 'έχει πάει στην America'), []);
  assert.deepEqual(m('Ο Τομ κι εγώ είμαστε στην Αυστραλία τώρα.', 'ο Tom κι εγώ είμαστε στην Australia τώρα'), []);
  assert.deepEqual(m('Ο Τομ ξέρει.', 'ο Tim ξέρει'), ['Τομ']);
  assert.deepEqual(m('Ο Τομ ξέρει.', 'ο Tom knows'), ['ξέρει']);
  assert.deepEqual(m('Αυτό είναι σημαντικό στοιχείο.', 'αυτό είναι σημαντικός τοιχίο'), []);
});

// Your third run and your word: "make it so the name isn't corrected".
test('heard: a name of the course is never marked, the words around it are', () => {
  const r: SoundRules = { ...EL, names: ['Γιώργος', 'Γιώργο', 'Μαρία'] }, m = (a: string, b: string) => marked(a, b, 'el', r);
  assert.deepEqual(m('Ο Γιώργος είναι εδώ.', 'ο Γεώργιος είναι εδώ'), []);
  assert.deepEqual(m('Η Μαρία ξέρει τι κάνει.', 'η Μαρί ξέρει τι κάνει'), []);
  assert.deepEqual(m('Θέλουμε τον Γιώργο.', 'θέλω τον Γεώργιο'), ['Θέλουμε']);
});

test('heard: said whole: every word, at most a one-letter word missing; nothing, a part or another word is not', () => {
  const whole = (a: string, b: string) => saidWhole(a, b, 'el', EL);
  assert.deepEqual(['θέλω ένα μήλο', 'θελω ενα μιλο', 'θέλω ένα', 'θέλω ένα γάλα', '', ' … '].map((h) => whole('Θέλω ένα μήλο.', h)), [true, true, false, false, false, false]);
  assert.equal(whole('Η Μαρία ξέρει.', 'Μαρία ξέρει'), true); assert.equal(whole('Ο Γιώργος;', 'ο'), false);
});
