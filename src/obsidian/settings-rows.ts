/**
 * The settings page as a list of rows. Obsidian 1.13 and later draws a page from such a list and finds each row
 * in its own settings search; an older one gets the same rows drawn one by one. So there is one description of the page.
 */
import { Setting, type ButtonComponent, type ColorComponent, type DropdownComponent, type ExtraButtonComponent, type SettingDefinitionGroup, type TextAreaComponent, type TextComponent, type ToggleComponent } from 'obsidian';

type Step = (s: Setting) => unknown;

/** One row, written like a Setting and drawn when it is needed. */
export class Row {
  name = ''; desc: string | DocumentFragment = ''; key = '';
  private readonly steps: Step[] = [];
  /** What only the row on the page has: its elements, a title that changes while you type. */
  live(f: Step): this { this.steps.push(f); return this; }
  /** Tells it from another of the same name, or keeps it the same row while its name changes. */
  setKey(key: string): this { this.key = key; return this; }
  setName(name: string): this { this.name = name; return this; }
  setDesc(desc: string | DocumentFragment): this { this.desc = desc; return this; }
  setClass(cls: string): this { return this.live((s) => s.setClass(cls)); }
  addText(f: (t: TextComponent) => unknown): this { return this.live((s) => s.addText((t) => { f(t); })); }
  addTextArea(f: (t: TextAreaComponent) => unknown): this { return this.live((s) => s.addTextArea((t) => { f(t); })); }
  addToggle(f: (t: ToggleComponent) => unknown): this { return this.live((s) => s.addToggle((t) => { f(t); })); }
  addDropdown(f: (d: DropdownComponent) => unknown): this { return this.live((s) => s.addDropdown((d) => { f(d); })); }
  addColorPicker(f: (c: ColorComponent) => unknown): this { return this.live((s) => s.addColorPicker((c) => { f(c); })); }
  addButton(f: (b: ButtonComponent) => unknown): this { return this.live((s) => s.addButton((b) => { f(b); })); }
  addExtraButton(f: (b: ExtraButtonComponent) => unknown): this { return this.live((s) => s.addExtraButton((b) => { f(b); })); }
  draw(s: Setting): void { for (const f of this.steps) f(s); }
}

/** Something that is no setting: a sentence, a row of tabs, a block of text. Not searched. */
interface Free { free: (el: HTMLElement) => void }
interface Group { heading: string; about: string; cls: string; plain: boolean; items: (Row | Free)[] }

export class Rows {
  private readonly groups: Group[] = [];
  private cls = '';

  private begin(plain: boolean, heading = '', about = ''): Group { const g = { heading, about, cls: this.cls, plain, items: [] }; this.groups.push(g); return g; }
  /** The group that rows go into now. What stands free is not in the same box as settings. */
  private at(plain: boolean): Group { const g = this.groups.at(-1); return g && g.plain === plain && g.cls === this.cls ? g : this.begin(plain); }

  /** A class for everything from here on. */
  dress(cls: string): void { this.cls = cls; }
  heading(name: string, about = ''): void { this.begin(false, name, about); }
  row(): Row { const x = new Row(); this.at(false).items.push(x); return x; }
  /** Drawn as it is, between the boxes of settings. */
  free(draw: (el: HTMLElement) => void): void { this.at(true).items.push({ free: draw }); }
  intro(text: string): void { this.free((el) => { el.createEl('p', { cls: 'csrs-settings-lede', text }); }); }
  /** Said in the place of a row, where there is none. */
  note(text: string): void { this.at(false).items.push({ free: (el) => { el.createDiv({ cls: 'csrs-muted csrs-small', text }); } }); }

  /** For Obsidian 1.13 and later. */
  definitions(): SettingDefinitionGroup[] {
    return this.groups.map((g, i) => ({
      type: 'group', id: g.heading || `group-${i}`, heading: g.heading, cls: `csrs-settings ${g.plain ? 'csrs-settings-plain ' : ''}${g.cls}`.trim(),
      items: [
        ...(g.about ? [{ name: '', id: 'about', desc: g.about, searchable: false, render: () => {} }] : []),
        ...g.items.map((x, n) => (x instanceof Row
          ? { name: x.name, id: x.key || x.name, desc: x.desc, render: (s: Setting) => { x.draw(s); } }
          : { name: '', id: `free-${n}`, searchable: false, render: (s: Setting) => { s.settingEl.empty(); s.settingEl.addClass('csrs-settings-free'); x.free(s.settingEl); } })),
      ],
    }));
  }

  /** For an older Obsidian. */
  draw(el: HTMLElement): void {
    for (const g of this.groups) {
      const box = g.cls ? el.createDiv({ cls: g.cls }) : el;
      if (g.heading) { const h = new Setting(box).setName(g.heading).setHeading(); if (g.about) h.setDesc(g.about); h.settingEl.addClass('csrs-settings-subhead'); }
      for (const x of g.items) {
        if (x instanceof Row) { const s = new Setting(box).setName(x.name); if (x.desc) s.setDesc(x.desc); x.draw(s); } else x.free(box);
      }
    }
  }
}
