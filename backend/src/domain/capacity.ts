export interface CapacityConfig {
  nodeMemoryMb: number;
  nodeReserveMb: number; // system, Mongo (cache+narzut), Traefik, API, zapas na piki
  instanceMemLimitMb: number;
}

/** max_instances węzła liczone z budżetu pamięci: floor((pamięć − rezerwa) / mem_limit). */
export function computeMaxInstances(c: CapacityConfig): number {
  if (c.instanceMemLimitMb <= 0) throw new Error('instanceMemLimitMb must be > 0');
  const budget = c.nodeMemoryMb - c.nodeReserveMb;
  return budget <= 0 ? 0 : Math.floor(budget / c.instanceMemLimitMb);
}

export function freeSlots(c: CapacityConfig, used: number): number {
  return Math.max(0, computeMaxInstances(c) - used);
}
