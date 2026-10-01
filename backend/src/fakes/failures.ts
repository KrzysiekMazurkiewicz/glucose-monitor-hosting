/** Wstrzykiwanie awarii do fake'ów: failOn('ensureContainer', n) – najbliższe n wywołań rzuci błąd. */
export class FailureInjector {
  private plan = new Map<string, number>();
  failOn(op: string, times = 1): void {
    this.plan.set(op, times);
  }
  clear(): void {
    this.plan.clear();
  }
  check(op: string): void {
    const n = this.plan.get(op) ?? 0;
    if (n > 0) {
      this.plan.set(op, n - 1);
      throw new Error(`injected failure: ${op}`);
    }
  }
}
