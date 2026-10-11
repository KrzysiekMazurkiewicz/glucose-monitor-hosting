import * as Print from 'expo-print';

/**
 * Druk karty (ICE, szkoła): Android otwiera swój ekran druku – drukarka albo „Zapisz jako PDF”, jak „Drukuj kartę” w panelu WWW.
 * Zwraca false tylko przy prawdziwym błędzie; wycofanie z ekranu druku błędem nie jest.
 */
export async function printHtml(html: string): Promise<boolean> {
  try {
    await Print.printAsync({ html });
    return true;
  } catch (e) {
    return /cancel/i.test(e instanceof Error ? e.message : String(e));
  }
}
