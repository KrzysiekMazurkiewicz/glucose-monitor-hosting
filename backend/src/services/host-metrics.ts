import { readFile, statfs } from 'node:fs/promises';

/** Odczyt CPU/RAM/dysku hosta, na którym działa proces API. Brak /proc (nie-Linux) → null, bez zgadywania. */
export interface HostReading {
  cpuPct: number | null;
  ramUsedGb: number | null;
  ramTotalGb: number | null;
  diskUsedGb: number | null;
  diskTotalGb: number | null;
}

interface CpuSnap { total: number; idle: number }
let lastCpu: CpuSnap | null = null;

const gb = (bytes: number) => Math.round((bytes / 1024 ** 3) * 10) / 10;

export async function readHostMetrics(): Promise<HostReading> {
  let cpuPct: number | null = null;
  try {
    const text = await readFile('/proc/stat', 'utf8');
    const line = text.split('\n').find((l) => l.startsWith('cpu '));
    if (line) {
      const parts = line.trim().split(/\s+/).slice(1).map(Number);
      const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
      const total = parts.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
      if (lastCpu && total > lastCpu.total) {
        const dt = total - lastCpu.total;
        const di = idle - lastCpu.idle;
        cpuPct = Math.max(0, Math.min(100, Math.round((1 - di / dt) * 1000) / 10));
      }
      lastCpu = { total, idle };
    }
  } catch { /* brak /proc/stat */ }

  let ramUsedGb: number | null = null;
  let ramTotalGb: number | null = null;
  try {
    const mem = await readFile('/proc/meminfo', 'utf8');
    const grab = (k: string) => {
      const m = new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(mem);
      return m ? Number(m[1]) : null;
    };
    const totalKb = grab('MemTotal');
    const availKb = grab('MemAvailable');
    if (totalKb && totalKb > 0) {
      ramTotalGb = gb(totalKb * 1024);
      if (availKb != null) ramUsedGb = gb((totalKb - availKb) * 1024);
    }
  } catch { /* brak /proc/meminfo */ }

  let diskUsedGb: number | null = null;
  let diskTotalGb: number | null = null;
  try {
    const s = await statfs('/');
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    if (total > 0) {
      diskTotalGb = gb(total);
      diskUsedGb = gb(Math.max(0, total - free));
    }
  } catch { /* statfs niedostępny */ }

  return { cpuPct, ramUsedGb, ramTotalGb, diskUsedGb, diskTotalGb };
}
