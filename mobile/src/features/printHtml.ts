import type { IcePublicCardDto, SchoolCardInput } from '@/api/dto';
import { formatIcePhone } from '@/domain/ice';
import { qrPath } from '@/ui/qr';

/*
 * Strony do druku karty ICE (A6, do portfela) i karty dla szkoły – te same treści co „Drukuj kartę” w panelu WWW (IcePage › PrintCard,
 * SchoolPage › PrintCard). Wszystko, co wpisał rodzic, idzie wyłącznie jako tekst (escape HTML): wpis nie może stać się kodem strony.
 */

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const multi = (s: string) => esc(s).replace(/\n/g, '<br>');

/** kod QR jako SVG o boku `mm` milimetrów (ta sama biblioteka co ekran) */
export function qrSvg(text: string, mm: number): string {
  const { n, d } = qrPath(text);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="${mm}mm" height="${mm}mm" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

const page = (lang: string, size: string, css: string, body: string) =>
  `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>@page { size: ${size}; margin: 6mm } body { font-family: sans-serif; color: #000; margin: 0 } ${css}</style></head><body>${body}</body></html>`;

/** teksty karty publicznej w JĘZYKU KARTY (nie aplikacji) – jak widok /i/:token */
export type IcePrintText = (key: string) => string;

/** karta ICE do portfela (szerokość A6, jak w panelu: na A4 do wycięcia): kod QR do linku i TYLKO pola publiczne (ta sama projekcja, którą serwer pokazuje po linku) */
export function iceCardHtml(v: IcePublicCardDto, url: string, t: IcePrintText): string {
  const row = (label: string, value: string | null | undefined, lines = false) => (value ? `<div class="row"><b>${esc(label)}</b><div>${lines ? multi(value) : esc(value)}</div></div>` : '');
  const date = v.birthDate ? v.birthDate.split('-').reverse().join(v.lang === 'pl' ? '.' : '/') : null;
  const contacts = v.contacts.map((c) => `${esc(c.name)}${c.relation ? ` (${esc(c.relation)})` : ''} ${esc(formatIcePhone(c.phone))}`).join(' · ');
  const doctor = v.doctor ? [v.doctor.name, v.doctor.phone ? formatIcePhone(v.doctor.phone) : ''].filter(Boolean).join(' ') : null;
  const css = '.card { max-width: 96mm; border: 2px solid #000; border-radius: 2mm; padding: 3mm; font-size: 9pt; line-height: 1.3 } .head { display: flex; gap: 3mm; align-items: flex-start } .tag { font-size: 7pt; font-weight: bold; text-transform: uppercase; letter-spacing: .12em } .name { font-size: 14pt; font-weight: bold; line-height: 1.15 } .row { margin-top: 1.5mm } .row b { display: block } .scan { font-size: 8pt; margin-top: 1mm } .foot { font-size: 7pt; margin-top: 2mm }';
  const body = `<div class="card"><div class="head">${qrSvg(url, 26)}<div><div class="tag">ICE · ${esc(t('tag'))}</div>${v.name ? `<div class="name">${esc(v.name)}</div>` : ''}${
    v.diabetesType ? `<div>${esc(t('diabetes'))}: ${esc(t(`types.${v.diabetesType}`))}</div>` : ''
  }<div class="scan">${esc(t('scan'))}</div></div></div>${row(t('helps'), v.helps, true)}${row(t('allergies'), v.allergies)}${row(t('medications'), v.medications, true)}${row(t('equipment'), v.equipment)}${row(t('birth'), date)}${
    contacts ? `<div class="row"><b>${esc(t('contacts'))}</b><div>${contacts}</div></div>` : ''
  }${row(t('doctor'), doctor)}${row(t('notes'), v.notes, true)}<div class="foot">${esc(t('foot'))}</div></div>`;
  return page(v.lang, 'A6', css, body);
}

/** karta dla szkoły (do klasy): kod QR do aktualnego stanu, gdy link działa, i instrukcje rodzica; progi w jednostce osoby */
export function schoolCardHtml(c: SchoolCardInput, url: string | null, t: (key: string, o?: Record<string, string>) => string, threshold: (mgdl: number) => string, lang: string): string {
  const row = (label: string, value: string, lines = false) => (value.trim() ? `<div class="row"><b>${esc(label)}</b><div>${lines ? multi(value) : esc(value)}</div></div>` : '');
  const phones = c.contacts.map((x) => `${esc(x.name)} ${esc(x.phone)}`).join(' · ');
  const css = '.card { max-width: 180mm; margin: 0 auto; border: 2px solid #000; border-radius: 3mm; padding: 6mm; font-size: 12pt; line-height: 1.35 } .head { display: flex; gap: 5mm; align-items: flex-start } .name { font-size: 20pt; font-weight: bold } .sub { font-size: 12pt } .scan { font-size: 11pt; margin-top: 2mm } .row { margin-top: 4mm } .row b { display: block } .foot { font-size: 9pt; margin-top: 5mm }';
  const body = `<div class="card"><div class="head">${url ? qrSvg(url, 32) : ''}<div><div class="name">${esc(c.childName)}</div><div class="sub">${esc([c.className, c.condition].filter((x) => x.trim()).join(' · '))}</div>${
    url ? `<div class="scan">${esc(t('school.printCard.scan'))}</div>` : ''
  }</div></div>${row(t('school.printCard.low', { n: threshold(c.lowThreshold) }), c.lowText, true)}${row(t('school.printCard.high', { n: threshold(c.highThreshold) }), c.highText, true)}${row(t('school.glucagon'), c.glucagon)}${
    phones ? `<div class="row"><b>${esc(t('school.printCard.call'))}</b><div>${phones}</div></div>` : ''
  }<div class="foot">${esc(t('school.printCard.foot'))}</div></div>`;
  return page(lang, 'A4', css, body);
}
