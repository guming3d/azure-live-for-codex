/** Only a window from the last picker can be shared, once. Never fall back to a display. */
export class WindowPicker {
  private offered = new Set<string>();
  private selected: string | null = null;

  offer<T extends { id: string }>(sources: T[]): T[] {
    this.selected = null;
    const windows = sources.filter((s) => s.id.startsWith("window:"));
    this.offered = new Set(windows.map((s) => s.id));
    return windows;
  }

  select(id: string): void {
    this.selected = this.offered.has(id) ? id : null;
    this.offered.clear();
  }

  async take<T extends { id: string }>(list: () => Promise<T[]>): Promise<T | undefined> {
    const id = this.selected;
    this.selected = null;
    if (!id) return undefined;
    return (await list()).find((s) => s.id === id);
  }
}
