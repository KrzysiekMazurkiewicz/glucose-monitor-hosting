export interface CapacityConfig {
  nodeMemoryMb: number;
  nodeReserveMb: number; // system, Mongo (cache+narzut), Traefik, API, zapas na piki
  instanceMemLimitMb: number;
  /** Twardy limit liczby instancji węzła (np. 3 w trybie testowym). Efektywny limit = min(budżet pamięci, maxInstances). */
  maxInstances?: number;
}

/** max_instances węzła: floor((pamięć − rezerwa) / mem_limit), obcięte twardym limitem `maxInstances` (jeśli ustawiony). */
export function computeMaxInstances(c: CapacityConfig): number {
  if (c.instanceMemLimitMb <= 0) throw new Error('instanceMemLimitMb must be > 0');
  const budget = c.nodeMemoryMb - c.nodeReserveMb;
  const byMemory = budget <= 0 ? 0 : Math.floor(budget / c.instanceMemLimitMb);
  return c.maxInstances === undefined ? byMemory : Math.min(byMemory, Math.max(0, c.maxInstances));
}

export function freeSlots(c: CapacityConfig, used: number): number {
  return Math.max(0, computeMaxInstances(c) - used);
}
