/** One grant from the latest picker, for the exact kind and source the user chose. */
export class WindowPicker {
  private offered = new Set<string>();
  private selected: string | null = null;
  private kind: "window" | "screen" = "window";
  private revision = 0;

  offer<T extends { id: string }>(sources: T[], kind: "window" | "screen" = "window"): T[] {
    this.revision++;
    this.selected = null;
    this.kind = kind;
    const windows = sources.filter((s) => s.id.startsWith(`${kind}:`));
    this.offered = new Set(windows.map((s) => s.id));
    return windows;
  }

  select(id: string): void {
    this.revision++;
    this.selected = this.offered.has(id) ? id : null;
    this.offered.clear();
  }

  async take<T extends { id: string }>(list: (kind: "window" | "screen") => Promise<T[]>): Promise<T | undefined> {
    const id = this.selected;
    const revision = this.revision;
    this.selected = null;
    if (!id) return undefined;
    const fresh = await list(this.kind);
    return revision === this.revision ? fresh.find((s) => s.id === id) : undefined;
  }
}
