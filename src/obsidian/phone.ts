/**
 * What only a phone needs: Obsidian's bar at the bottom steps aside while a card is asked, and links
 * open a page from outside Obsidian (an icon on the Home Screen, a control on the Lock Screen, a shortcut).
 */

/** Obsidian's own bar. Not part of its documented interface: where these two are missing, nothing happens. */
export interface Bar { hide?: () => void; show?: () => void }

/** Puts the bar away while a card is asked and brings it back after, but never moves a bar it did not put away. */
export class BottomBar {
  private away = false;
  private typing = false;
  private readonly o: { bar: () => Bar | null | undefined; asking: () => boolean; mark: (away: boolean) => void };
  constructor(o: BottomBar['o']) { this.o = o; }
  update(): void {
    const want = this.o.asking(), bar = this.o.bar();
    if (!bar?.hide || !bar.show) return;
    if (want) bar.hide();
    else if (this.away && !this.typing) bar.show(); // with the keyboard up Obsidian has hidden it, and brings it back itself
    if (want !== this.away) this.o.mark(want);
    this.away = want;
  }
  /** The plugin goes: the bar must not stay away. */
  leave(): void { if (this.away) { this.o.bar()?.show?.(); this.o.mark(false); this.away = false; } }
  /** Obsidian shows its bar again whenever the keyboard goes. */
  keyboard(up: boolean): void { this.typing = up; if (!up) this.update(); }
}

export type LinkTo = 'today' | 'learn' | 'word' | 'poems' | 'sentences';
const LINKS: readonly LinkTo[] = ['today', 'learn', 'word', 'poems', 'sentences'];
/** obsidian://custom-srs?open=learn. Anything else opens Today: a link never fails and never changes anything. */
export const linkTo = (p: Readonly<Record<string, string>>): LinkTo => LINKS.find((x) => x === p.open?.toLowerCase()) ?? 'today';

/** Icons of the commands: the bar at the bottom, the toolbar over the keyboard and the pull-down draw them. */
const ICONS: Readonly<Record<string, string>> = {
  'poems-open': 'feather', 'poems-learn': 'feather', 'poems-find': 'text-search', 'start-review': 'graduation-cap', 'facts-learn': 'file-text', 'new-drill': 'dumbbell',
  'mark-reviewed': 'badge-check', unsign: 'undo-2', reveal: 'eye', 'rate-again': 'rotate-ccw', 'rate-hard': 'signal-low', 'rate-good': 'check', 'rate-easy': 'check-check',
  'end-review': 'x', 'undo-rating': 'undo-2', 'open-browser': 'table-2', 'vocab-review': 'languages', 'vocab-learn': 'sparkles', 'vocab-sentences': 'message-circle',
  'vocab-practice': 'pen-line', 'vocab-basic-words': 'list', 'vocab-new-concept': 'plus', 'own-find-word': 'search', 'own-capture-word': 'clipboard-plus',
  'vocab-add-language': 'globe', 'vocab-import': 'import', 'vocab-media': 'image',
};
export const iconOf = (id: string): string => ICONS[id] ?? (id.startsWith('flag-') ? 'flag' : 'layers');
