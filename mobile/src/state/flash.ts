/** krótki komunikat na następny ekran (np. „Zapisano kartę” po powrocie z edycji): ekran docelowy odbiera go raz, przy pokazaniu */
const messages = new Map<string, string>();

export function setFlash(key: string, text: string): void {
  messages.set(key, text);
}

export function takeFlash(key: string): string | null {
  const text = messages.get(key) ?? null;
  messages.delete(key);
  return text;
}
