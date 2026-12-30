// Smoke test of the built bundle with a stub 'obsidian' module: it loads, registers what it should, and writes nothing.
// It does not prove anything renders in Obsidian.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const SRS = fileURLToPath(new URL('../dist', import.meta.url));

test('Custom SRS: main.js loads; onload registers its view, commands, ribbon icon and settings tab, and writes nothing', { skip: !existsSync(join(SRS, 'main.js')) && 'run npm run build first' }, async () => {
  const calls: string[] = [];
  class Base { constructor(..._a: unknown[]) {} }
  class Plugin {
    app = {
      vault: new Proxy({}, { get: (_t, k) => k === 'on' ? () => ({}) : () => { calls.push(`vault.${String(k)}`); } }),
      workspace: { onLayoutReady: () => calls.push('onLayoutReady') },
    };
    async loadData() { return null; }
    registerView(type: string) { calls.push(`view:${type}`); }
    addCommand(c: { id: string }) { calls.push(`command:${c.id}`); }
    addRibbonIcon() { calls.push('ribbon'); }
    registerObsidianProtocolHandler() {} addSettingTab() { calls.push('settings'); }
    addStatusBarItem() { calls.push('statusbar'); return { addClass() {}, setText() {}, setAttr() {} }; }
    registerEditorExtension() { calls.push('editor-extension'); }
  }
  const obsidian = { Platform: {}, debounce: (f: unknown) => f, editorInfoField: {}, Plugin, ItemView: Base, FileView: Base, FileSystemAdapter: Base, Menu: Base, Notice: Base, TFile: Base,
    TAbstractFile: Base, requireApiVersion: () => true, PluginSettingTab: Base, Setting: Base, Modal: Base, TextFileView: Base };
  const mod = { exports: {} as Record<string, unknown> };
  const req = (name: string) => {
    if (name === 'obsidian') return obsidian;
    if (name === '@codemirror/view') return { EditorView: { updateListener: { of: (f: unknown) => f } }, ViewPlugin: { fromClass: () => ({}) } };
    if (name === 'fs' || name === 'os' || name === 'path') return new Proxy({}, { get: (_t, k) => () => { calls.push(`${name}.${String(k)}`); } });
    throw new Error(`unexpected require ${name}`);
  };
  const activeDocument = { createElement: () => ({ getContext: () => null }) };
  runInNewContext(readFileSync(join(SRS, 'main.js'), 'utf-8'), { module: mod, exports: mod.exports, require: req, console, TextEncoder, structuredClone, activeDocument, document: { body: { style: { setProperty() {}, removeProperty() {} } } } });
  const P = mod.exports.default as new () => { onload(): Promise<void> };
  await new P().onload();
  // Since the split no canvas tool is registered here: no portal or scroll command, no editor extension.
  assert.deepEqual(calls.sort(), ['command:end-review', 'command:facts-learn', 'command:flag-blue', 'command:flag-green', 'command:flag-orange', 'command:flag-pink', 'command:flag-purple', 'command:flag-red', 'command:flag-turquoise',
    'command:mark-reviewed', 'command:new-drill', 'command:open-browser', 'command:open-view', 'command:own-capture-word', 'command:own-find-word', 'command:poems-find', 'command:poems-learn', 'command:poems-open', 'command:rate-again', 'command:rate-easy', 'command:rate-good', 'command:rate-hard', 'command:reveal', 'command:start-review', 'command:undo-rating', 'command:unsign', 'command:vocab-add-language', 'command:vocab-basic-words', 'command:vocab-import', 'command:vocab-learn', 'command:vocab-media', 'command:vocab-new-concept', 'command:vocab-practice', 'command:vocab-review', 'command:vocab-sentences',
    'onLayoutReady', 'ribbon', 'ribbon', 'ribbon', 'settings', 'statusbar', 'view:canvas-srs-main', 'view:csrs-browser', 'view:csrs-facts', 'view:csrs-poem', 'view:csrs-poem-learn', 'view:csrs-vocab']);
  const manifest = JSON.parse(readFileSync(join(SRS, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.id, 'canvas-srs'); // kept, so your data.json, log folder setting and hotkeys carry over
  assert.equal(manifest.name, 'Custom SRS');
  assert.equal(manifest.isDesktopOnly, false); // since 2026-12-25
});

test('open-canvas tracking survives a deferred tab (no addAction) and buttons only real canvas views', { skip: !existsSync(join(SRS, 'main.js')) && 'run npm run build first' }, () => {
  class Base { constructor(..._a: unknown[]) {} }
  class FileView extends Base { file: { path: string } | null = null; actions = 0; addAction() { this.actions++; return { toggleClass() {}, setAttr() {}, remove: () => { this.actions--; } }; } }
  const real = new FileView(); real.file = { path: 'year 4/a.canvas' };
  const deferred = { getViewType: () => 'canvas' }; // what a background tab is after a reload
  class Plugin {
    app = { workspace: { getLeavesOfType: () => [{ view: deferred }, { view: real }], on: () => ({}) } };
    registerEvent() {} registerObsidianProtocolHandler() {}
  }
  const obsidian = { Platform: {}, setIcon() {}, Plugin, ItemView: Base, FileView, FileSystemAdapter: Base, Menu: Base, Notice: Base, TFile: Base,
    TAbstractFile: Base, requireApiVersion: () => true, PluginSettingTab: Base, Setting: Base, Modal: Base, TextFileView: Base };
  const mod = { exports: {} as Record<string, unknown> };
  runInNewContext(readFileSync(join(SRS, 'main.js'), 'utf-8'), { module: mod, exports: mod.exports, require: (n: string) => (n === 'obsidian' ? obsidian : {}), console, TextEncoder });
  const p = new (mod.exports.default as new () => Record<string, unknown>)();
  (p.trackOpenCanvases as () => void).call(p);
  (p.trackOpenCanvases as () => void).call(p);
  assert.equal(real.actions, 3); // the sign-off tick and, beside it, the curriculum cap and the flag
  assert.deepEqual([...(p.openCanvases as Set<string>)], ['year 4/a.canvas']);
  // Switched off, as in an update: its buttons go, or the next copy would put its own beside them.
  Object.assign(p, { paintCustomColors() {}, bottomBar: { leave() {} } });
  (p.onunload as () => void).call(p);
  assert.equal(real.actions, 0);
});
