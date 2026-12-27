/**
 * Sentence work and translation. Nothing runs unless you ask. The network is
 * passed in (`Http`), so this file stays pure and the tests use stubs; the plugin passes Obsidian's requestUrl.
 *
 * What leaves the machine: only sentences and headwords, and only to DeepL when you have set a key. The local
 * model sees the list of words you have met. Never a note's other text.
 */

export interface HttpRequest { url: string; method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string }
export interface HttpResponse { status: number; json: unknown; text: string }
export type Http = (r: HttpRequest) => Promise<HttpResponse>;

export interface LlmConfig { endpoint: string; model: string }

/** Reasoning models (Qwen 3.5) may put their thinking in the reply: drop it. */
export function stripThinking(s: string): string {
  return s.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*?<\/think>/i, '').trim();
}

/** One chat completion from an OpenAI-compatible server (LM Studio, llama.cpp, Ollama's /v1). */
export async function chat(http: Http, cfg: LlmConfig, messages: { role: 'system' | 'user'; content: string }[], temperature = 0.7, more: Record<string, unknown> = {}): Promise<string> {
  const url = `${cfg.endpoint.replace(/\/+$/, '')}/v1/chat/completions`;
  const r = await http({ url, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: cfg.model || undefined, messages, temperature, stream: false, ...more }) });
  if (r.status >= 400) throw new Error(`the local model answered ${r.status}: ${r.text.slice(0, 200)}`);
  const content = (r.json as { choices?: { message?: { content?: string } }[] })?.choices?.[0]?.message?.content;
  if (typeof content !== 'string') throw new Error('the local model gave no answer');
  return stripThinking(content);
}

/**
 * Ask without the model's "thinking": for a name or a translation it takes over a minute and adds nothing
 *. A server that refuses the field is asked plainly.
 */
export async function quick(ask: (more: Record<string, unknown>) => Promise<string>, more: Record<string, unknown> = {}): Promise<string> {
  try { return await ask({ reasoning_effort: 'none', ...more }); }
  catch (e) { if (!/answered 4\d\d/.test((e as Error).message)) throw e; return ask({}); }
}

/** The prompt for practice sentences: only words you have met, in the target language, no English. */
export function sentencePrompt(language: string, known: readonly string[], n: number, focus: readonly string[] = []): { role: 'system' | 'user'; content: string }[] {
  const list = known.slice(0, 400).join(', ');
  return [
    { role: 'system', content: `You write short, natural ${language} sentences for a learner. Use only the words in the learner's list, in any grammatical form. Write nothing in English. Answer with a JSON array of strings and nothing else.` },
    { role: 'user', content: `Words the learner has met: ${list}.${focus.length ? ` Use these where you can: ${focus.join(', ')}.` : ''} Write ${n} different sentences of 3 to 9 words, everyday situations, each a complete sentence.` },
  ];
}

/** Sentences from the model's reply: a JSON array, or failing that one per line (numbering and quotes removed). */
export function parseSentences(reply: string): string[] {
  const m = /\[[\s\S]*\]/.exec(reply);
  if (m) {
    try {
      const a = JSON.parse(m[0]) as unknown;
      if (Array.isArray(a)) return [...new Set(a.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean))];
    } catch { /* fall through */ }
  }
  return [...new Set(reply.split('\n').map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').replace(/^["“«]|["”»]$/g, '').trim()).filter((l) => l.length > 2 && !/^```/.test(l)))];
}

/** The local model's comment on your own sentence: labelled as an opinion by the caller. */
export function opinionPrompt(language: string, sentence: string): { role: 'system' | 'user'; content: string }[] {
  return [
    { role: 'system', content: `You are a careful ${language} teacher. Reply in at most three short sentences in English. If the sentence is correct and natural, say so. If not, give the corrected sentence and the one reason. Do not invent rules.` },
    { role: 'user', content: sentence },
  ];
}

// ---- translation ----------------------------------------------------------------------------------

export interface TranslateConfig {
  /** DeepL key; empty = DeepL off. Keys ending ':fx' are Free (api-free.deepl.com). */
  deeplKey: string;
  /** Stop using DeepL at this share of the month's limit. */
  stopAt: number;
  /** Fallback: the local model and the model to use (empty = the server's loaded model). */
  llm: LlmConfig;
  /** What a single word means, for DeepL to choose by; it is not translated and not counted. */
  context?: string;
}

export interface Translation { text: string; service: 'deepl' | 'local'; note?: string }

const isFree = (key: string) => key.trim().endsWith(':fx');
const deeplBase = (key: string) => (isFree(key) ? 'https://api-free.deepl.com' : 'https://api.deepl.com');
const deeplHeaders = (key: string) => ({ Authorization: `DeepL-Auth-Key ${key.trim()}`, 'Content-Type': 'application/json' });

/** DeepL's characters used and limit this month, or null if it cannot be read. */
export async function deeplUsage(http: Http, key: string): Promise<{ used: number; limit: number } | null> {
  if (!key.trim()) return null;
  const r = await http({ url: `${deeplBase(key)}/v2/usage`, method: 'GET', headers: deeplHeaders(key) });
  const j = r.json as { character_count?: number; character_limit?: number } | null;
  if (r.status >= 400 || typeof j?.character_count !== 'number' || typeof j?.character_limit !== 'number') return null;
  return { used: j.character_count, limit: j.character_limit };
}

/**
 * Why DeepL should not be asked for `chars` more characters, or null. Usage that cannot be read stops a paid key, which
 * could cost money, and not a free one, which DeepL ends at its limit itself.
 */
async function deeplStop(http: Http, cfg: TranslateConfig, chars: number): Promise<string | null> {
  const u = await deeplUsage(http, cfg.deeplKey);
  if (!u) return isFree(cfg.deeplKey) ? null : 'DeepL not used: this month\u2019s usage could not be read';
  return u.used + chars > u.limit * cfg.stopAt ? `DeepL stopped at ${Math.round(cfg.stopAt * 100)} % of this month's ${u.limit.toLocaleString('en')} characters` : null;
}

/** DeepL's language code: its own target code where set, else the ISO code in capitals; English target is EN-GB. */
export function deeplCode(code: string, override?: string, target = false): string {
  if (override) return override.toUpperCase();
  const c = code.toUpperCase();
  return target && c === 'EN' ? 'EN-GB' : c;
}

/**
 * Translate, DeepL first and the local model as fallback. DeepL is skipped,
 * with the reason in `note`, when there is no key, the month's usage has reached `stopAt` (or cannot be read, with a paid key), or it fails.
 */
export async function translate(http: Http, cfg: TranslateConfig, text: string, from: { code: string; name: string; deepl?: string }, to: { code: string; name: string; deepl?: string }): Promise<Translation> {
  let note: string | undefined;
  if (cfg.deeplKey.trim()) {
    try {
      const stop = await deeplStop(http, cfg, text.length);
      if (stop) note = stop;
      else {
        const r = await http({
          url: `${deeplBase(cfg.deeplKey)}/v2/translate`, method: 'POST', headers: deeplHeaders(cfg.deeplKey),
          body: JSON.stringify({ text: [text], source_lang: deeplCode(from.code, from.deepl), target_lang: deeplCode(to.code, to.deepl, true), ...(cfg.context ? { context: cfg.context } : {}) }),
        });
        const t = (r.json as { translations?: { text?: string }[] })?.translations?.[0]?.text;
        if (r.status < 400 && typeof t === 'string') return { text: t, service: 'deepl' };
        note = r.status === 403 ? 'DeepL does not accept the key' : r.status === 456 ? 'DeepL: this month\u2019s characters are used up' : `DeepL answered ${r.status}`;
      }
    } catch (e) { note = `DeepL unreachable (${(e as Error).message})`; }
  } else note = 'no DeepL key';
  const ask = (more: Record<string, unknown>) => chat(http, cfg.llm, [
    { role: 'system', content: `Translate from ${from.name} to ${to.name}. Reply with the translation only.` },
    { role: 'user', content: text },
  ], 0.1, more);
  // Both failed: why DeepL did not answer is what you can do something about.
  const out = await quick(ask).catch((e: Error) => { throw cfg.deeplKey.trim() && note ? new Error(`${note}; ${e.message}`) : e; });
  return { text: out.split('\n')[0].trim(), service: 'local', note };
}

/** The chat models a local server lists (embedding models left out). */
export async function listModels(http: Http, endpoint: string): Promise<string[]> {
  const r = await http({ url: `${endpoint.replace(/\/+$/, '')}/v1/models`, method: 'GET' });
  if (r.status >= 400) throw new Error(`the local model server answered ${r.status}`);
  return ((r.json as { data?: { id?: string }[] })?.data ?? []).map((m) => m.id ?? '').filter((id) => id && !/embed/i.test(id));
}

/**
 * Many short texts at once: DeepL takes 50 a request, so a list of words costs a few requests, not one each.
 * What DeepL cannot do goes to the local model one by one, as `translate` does.
 */
export async function translateMany(http: Http, cfg: TranslateConfig, texts: readonly string[], from: { code: string; name: string; deepl?: string }, to: { code: string; name: string; deepl?: string }): Promise<Translation[]> {
  const out: Translation[] = [];
  let deepl = !!cfg.deeplKey.trim();
  if (deepl && await deeplStop(http, cfg, texts.join('').length).catch(() => (isFree(cfg.deeplKey) ? null : 'unreachable'))) deepl = false;
  for (let i = 0; deepl && i < texts.length; i += 50) {
    const part = texts.slice(i, i + 50);
    const r = await http({
      url: `${deeplBase(cfg.deeplKey)}/v2/translate`, method: 'POST', headers: deeplHeaders(cfg.deeplKey),
      body: JSON.stringify({ text: part, source_lang: deeplCode(from.code, from.deepl), target_lang: deeplCode(to.code, to.deepl, true) }),
    }).catch(() => null);
    const t = (r?.json as { translations?: { text?: string }[] } | null)?.translations;
    if (!r || r.status >= 400 || t?.length !== part.length) break;
    out.push(...t.map((x) => ({ text: x.text ?? '', service: 'deepl' as const })));
  }
  while (out.length < texts.length) out.push(await translate(http, deepl ? cfg : { ...cfg, deeplKey: '' }, texts[out.length], from, to));
  return out;
}

/** Whether a model server's address is this computer, so that nothing sent to it leaves. */
export function isThisComputer(url: string): boolean {
  let host: string;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127\.\d+\.\d+\.\d+$/.test(host);
}
