/** nazwa węzła do pokazania w panelu admina: HOST_LABEL dla tego węzła, inaczej sam identyfikator (HOST_ID / instances.host_id) */
export const hostLabelOf = (cfg: { hostId: string; hostLabel: string | null }, hostId: string | null): string | null =>
  hostId && hostId === cfg.hostId && cfg.hostLabel ? cfg.hostLabel : hostId;
