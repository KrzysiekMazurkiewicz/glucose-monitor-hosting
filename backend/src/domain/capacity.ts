export interface CapacityConfig {
  nodeMemoryMb: number;
  nodeReserveMb: number; // system, Mongo (cache+narzut), Traefik, API, zapas na piki
  instanceMemLimitMb: number;
  /**
   * Wartość STARTOWA limitu instancji węzła (np. 3 w trybie testowym). Bez ustawienia z panelu efektywny limit = min(budżet pamięci, maxInstances).
   * Ustawienie z panelu (admin_settings.beta_seats) ją zastępuje i może ją przekroczyć. Wyjątek: 0 to zamrożenie (nowe instancje nie powstają
   * niezależnie od panelu), tak jak w runbookach cutoveru i trybu testowego.
   */
  maxInstances?: number;
}

/**
 * Techniczna górna granica liczby miejsc w becie ustawianej z panelu. To ochrona przed literówką (nie otwieramy rejestracji bez końca),
 * a NIE limit sprzętu: ile instancji naprawdę zmieści węzeł, pokazuje `memoryBudgetInstances` i kalkulator „Czy się zmieści?”.
 */
export const SEATS_TECHNICAL_MAX = 1000;

/** Ile instancji mieści sam budżet pamięci węzła: floor((pamięć − rezerwa) / mem_limit). Podpowiedź dla panelu, nie sufit. */
export function memoryBudgetInstances(c: CapacityConfig): number {
  if (c.instanceMemLimitMb <= 0) throw new Error('instanceMemLimitMb must be > 0');
  const budget = c.nodeMemoryMb - c.nodeReserveMb;
  return budget <= 0 ? 0 : Math.floor(budget / c.instanceMemLimitMb);
}

/** Budżet pamięci węzła w MB (pamięć − rezerwa), nigdy ujemny. */
export function memoryBudgetMb(c: CapacityConfig): number {
  return Math.max(0, c.nodeMemoryMb - c.nodeReserveMb);
}

/** Wartość startowa limitu węzła: budżet pamięci obcięty `maxInstances` (jeśli ustawiony). Panel może ją nadpisać (patrz effectiveMaxInstances). */
export function computeMaxInstances(c: CapacityConfig): number {
  const byMemory = memoryBudgetInstances(c);
  return c.maxInstances === undefined ? byMemory : Math.min(byMemory, Math.max(0, c.maxInstances));
}

export function freeSlots(c: CapacityConfig, used: number): number {
  return Math.max(0, computeMaxInstances(c) - used);
}
