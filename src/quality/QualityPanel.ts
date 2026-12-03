import './quality.css';
import { qualityLabelColors } from './colors';
import { download } from '../exports';
import {
  createQualityLabel,
  DEFAULT_QUALITY_CATEGORIES,
  exportQualityLabelsCsv,
  QUALITY_LABEL_COLUMNS,
  qualityLabelId,
  qualityLabelRows,
  QualityLabelStore,
} from './store';
import type { QualityLabel } from './types';

const PROJECT_KEY = 'cytorecorder-qc-project';

/** Whole-image QC labeling, not per-object: addresses "Add whole-image quality
 * annotation workflow". Default categories Good / Out-of-focus / Debris, one
 * label per image stored only in this browser and resumable — reopening the
 * same image shows and can overwrite its prior label. Labels recorded before
 * the annotator was removed may still carry an annotator name in their id. */
export class QualityPanel {
  private readonly store = new QualityLabelStore();
  private readonly projectInput: HTMLInputElement;
  private readonly pathEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly countEl: HTMLElement;
  private readonly labelsEl: HTMLElement;
  private buttons: HTMLButtonElement[] = [];
  private image?: { path: string; project: string };
  private current?: QualityLabel;
  private readonly categories: string[];

  constructor(
    private readonly host: HTMLElement,
    options: { categories?: string[] } = {},
  ) {
    this.categories = options.categories?.length ? options.categories : DEFAULT_QUALITY_CATEGORIES;
    host.className = 'quality-panel';
    host.innerHTML = `
      <h3>Whole-image quality</h3>
      <p class="hint">Label this whole image, not an individual object. Stored only in this browser, one label per image; reopening the same image resumes it.</p>
      <div class="quality-field"><label for="qc-project">Project</label><input id="qc-project" type="text" maxlength="500" placeholder="e.g. Bandicoot"></div>
      <p id="qc-path" class="hint"></p>
      <div id="qc-labels" class="quality-labels"></div>
      <p id="qc-status" class="hint" role="status" aria-live="polite"></p>
      <div class="quality-export-row"><span id="qc-count" class="hint"></span><button id="qc-export" type="button" class="secondary">Export quality labels (CSV)</button></div>
    `;
    this.projectInput = host.querySelector('#qc-project')!;
    this.pathEl = host.querySelector('#qc-path')!;
    this.statusEl = host.querySelector('#qc-status')!;
    this.countEl = host.querySelector('#qc-count')!;
    this.labelsEl = host.querySelector('#qc-labels')!;
    this.projectInput.value = localStorage.getItem(PROJECT_KEY) ?? '';
    this.projectInput.oninput = () => localStorage.setItem(PROJECT_KEY, this.projectInput.value);
    this.renderCategoryButtons();
    host.querySelector<HTMLButtonElement>('#qc-export')!.onclick = () => void this.exportAll('csv');
    void this.updateCount();
  }

  private renderCategoryButtons(): void {
    this.labelsEl.replaceChildren();
    const colorOf = qualityLabelColors(this.categories);
    this.buttons = this.categories.map((category) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'secondary quality-label-button';
      b.style.setProperty('--label-color', colorOf(category));
      b.textContent = category;
      b.disabled = !this.image;
      b.onclick = () => void this.save(category);
      this.labelsEl.append(b);
      return b;
    });
    this.updateButtonStates();
  }

  /** Lets the companion `cytorecorder review` CLI's `?project=` URL
   * param prefill the field before any image is even loaded, without
   * clobbering a value the person already typed or had saved locally. */
  prefillProject(name: string): void {
    if (!name || this.projectInput.value) return;
    this.projectInput.value = name;
    localStorage.setItem(PROJECT_KEY, name);
  }

  /** The tiled-overview batch bar and this panel share one implicit per-browser
   * identity, so labels applied to many images at once and labels applied to
   * one image at a time resume under the same (image) keys. */
  annotator(): string {
    return '';
  }

  project(): string {
    return this.projectInput.value.trim();
  }

  categoryList(): string[] {
    return [...this.categories];
  }

  /** Any saved label per path (one IndexedDB read, mapped locally) so the
   * tiled overview can badge already-labeled tiles. */
  async labelsForPaths(paths: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const all = await this.store.list();
    for (const label of all)
      if (paths.includes(label.imagePath)) result.set(label.imagePath, label.qualityLabel);
    return result;
  }

  /** Applies one category to many whole images at once. Upserts with the same
   * (image) composite id: a prior label keeps its created_at and gains an
   * updated_at; images not yet labeled start fresh records. */
  async saveBatch(
    items: { path: string; qualityLabel: string }[],
    project: string,
  ): Promise<number> {
    const all = await this.store.list(),
      existing = new Map(all.map((label) => [label.id, label]));
    for (const item of items) {
      const prior = existing.get(qualityLabelId(item.path, this.annotator()));
      const record = createQualityLabel(
        item.path,
        project,
        this.annotator(),
        item.qualityLabel,
        prior,
      );
      await this.store.put(record);
    }
    await this.updateCount();
    return items.length;
  }

  /** Exports every saved label in this browser (never just a selection) and
   * returns a one-line result message, also shown in this panel's status. */
  exportAll(format: 'csv' | 'parquet' = 'csv'): Promise<string> {
    return this.exportAllInternal(format);
  }

  /** Switches the panel to a newly shown whole image; undefined disables it
   * (nothing to label — e.g. back in single-objects mode). */
  setImage(image: { path: string; project: string } | undefined): void {
    this.image = image;
    if (image && !this.projectInput.value) this.projectInput.value = image.project;
    this.pathEl.textContent = image ? image.path : '';
    for (const b of this.buttons) b.disabled = !image;
    this.statusEl.textContent = '';
    void this.refresh();
  }

  private async refresh(): Promise<void> {
    if (!this.image) {
      this.current = undefined;
      this.updateButtonStates();
      return;
    }
    try {
      this.current = await this.store.get(qualityLabelId(this.image.path, this.annotator()));
    } catch {
      this.current = undefined;
    }
    this.updateButtonStates();
  }

  private updateButtonStates(): void {
    for (const b of this.buttons)
      b.classList.toggle(
        'quality-label-selected',
        !!this.current && this.current.qualityLabel === b.textContent,
      );
    this.statusEl.textContent = this.current
      ? `Saved "${this.current.qualityLabel}" at ${new Date(this.current.updatedAt).toLocaleString()}`
      : '';
  }

  private async save(category: string): Promise<void> {
    if (!this.image) return;
    try {
      const record = createQualityLabel(
        this.image.path,
        this.projectInput.value.trim(),
        this.annotator(),
        category,
        this.current,
      );
      await this.store.put(record);
      this.current = record;
      this.updateButtonStates();
      await this.updateCount();
    } catch (e) {
      this.statusEl.textContent = e instanceof Error ? e.message : String(e);
    }
  }

  private async updateCount(): Promise<void> {
    try {
      const all = await this.store.list();
      this.countEl.textContent = `${all.length} quality label${all.length === 1 ? '' : 's'} saved locally.`;
    } catch {
      this.countEl.textContent = '';
    }
  }

  private async exportAllInternal(format: 'csv' | 'parquet'): Promise<string> {
    let message: string;
    try {
      const all = await this.store.list();
      const bytes =
        format === 'csv'
          ? new TextEncoder().encode(exportQualityLabelsCsv(all))
          : await (
              await import('../database')
            ).exportRecords(qualityLabelRows(all), QUALITY_LABEL_COLUMNS, 'parquet');
      const saved = await this.saveViaPicker(bytes, all.length, format);
      if (saved !== undefined) message = saved;
      else {
        download(
          bytes,
          format === 'csv' ? 'quality-labels.csv' : 'quality_labels.parquet',
          format === 'csv' ? 'text/csv' : 'application/vnd.apache.parquet',
        );
        message = `Downloaded ${all.length} quality label(s) as ${format.toUpperCase()}.`;
      }
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    this.statusEl.textContent = message;
    return message;
  }

  /** File System Access API: a native Save-As dialog with a suggested
   * filename, so exporting lands directly where the person picks (e.g. the
   * `cytorecorder review` CLI's printed output folder) with no
   * separate move-from-Downloads step. Returns false (never throws) when
   * the API is unavailable (Firefox, older Safari) so the caller falls back
   * to the plain download; a user-cancelled picker also counts as handled,
   * not a failure, since nothing was supposed to be written. Returns the
   * result message when handled (empty when cancelled), else undefined. */
  private async saveViaPicker(
    bytes: Uint8Array,
    count: number,
    format: 'csv' | 'parquet',
  ): Promise<string | undefined> {
    const picker = (
      window as Window & {
        showSaveFilePicker?: (options: {
          suggestedName: string;
          types: { description: string; accept: Record<string, string[]> }[];
        }) => Promise<FileSystemFileHandle>;
      }
    ).showSaveFilePicker;
    if (!picker) return undefined;
    try {
      const handle = await picker({
        suggestedName: `quality_labels.${format}`,
        types:
          format === 'csv'
            ? [{ description: 'CSV', accept: { 'text/csv': ['.csv'] } }]
            : [
                {
                  description: 'Parquet',
                  accept: { 'application/vnd.apache.parquet': ['.parquet'] },
                },
              ],
      });
      const writable = await handle.createWritable();
      await writable.write(new Uint8Array(bytes));
      await writable.close();
      return `Saved ${count} quality label(s) to ${handle.name}.`;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return ''; // user cancelled
      return undefined; // any other failure: fall back to a plain download
    }
  }

  destroy(): void {
    this.store.close();
  }
}
