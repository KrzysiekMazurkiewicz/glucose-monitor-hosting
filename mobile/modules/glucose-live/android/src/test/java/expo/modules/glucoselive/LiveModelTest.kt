package expo.modules.glucoselive

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

class LiveModelTest {
  private val pl = Locale.forLanguageTag("pl-PL")
  private val en = Locale.forLanguageTag("en-GB")
  private val now = 1_791_662_400_000L // 2026-10-10T20:00:00Z
  private val strings = LiveStrings.fromJson(
    JSONObject(
      """{"justNow":"przed chwilą","minAgo":"{n} min temu","hoursAgo":"{n} h temu","noNewData":"brak nowych danych od {n} min",
         "noReadings":"brak odczytów","ackedBy":"{who} się tym zajmuje","rules":{"urgent_low":"Bardzo niski cukier"}}""",
    ),
  )

  private fun person(value: Double?, at: Long?, mmol: Boolean = false, direction: String? = "Flat", delta: Double? = 2.0, alarm: LiveAlarm? = null) =
    LivePerson("s", "Zosia", mmol, false, value, direction, delta, at, emptyList(), alarm)

  @Test
  fun `parsuje odpowiedź serwera`() {
    val snap = LiveModel.parse(
      """{"serverTime":"2026-10-10T20:00:00.000Z","items":[
        {"subscriptionId":"a","subdomain":"zosia","units":"mmol","unreachable":false,
         "current":{"value":70,"direction":"SingleDown","delta5":-10,"at":"2026-10-10T19:59:00.000Z"},
         "spark":[[1791662040000,80],[1791662340000,70]],
         "alarm":{"rule":"urgent_low","since":"2026-10-10T19:58:00.000Z","ackedBy":null}},
        {"subscriptionId":"b","subdomain":"kuba","units":"mg/dl","unreachable":true,"current":null,"spark":[],"alarm":null}]}""",
    )
    assertEquals(now, snap.serverTime)
    val z = snap.persons[0]
    assertEquals("Zosia", z.name)
    assertTrue(z.mmol)
    assertEquals(70.0, z.value!!, 0.0)
    assertEquals("SingleDown", z.direction)
    assertEquals(-10.0, z.delta5!!, 0.0)
    assertEquals(now - 60_000L, z.at)
    assertEquals(listOf(1_791_662_040_000L to 80.0, 1_791_662_340_000L to 70.0), z.spark)
    assertEquals(LiveAlarm("urgent_low", now - 120_000L, null), z.alarm)
    val k = snap.persons[1]
    assertEquals("Kuba", k.name)
    assertTrue(k.unreachable)
    assertNull(k.value)
    assertNull(k.at)
    assertNull(k.alarm)
  }

  @Test
  fun `wartości i zmiana jak w aplikacji`() {
    assertEquals("124", LiveModel.formatValue(123.6, false, pl))
    assertEquals("6,9", LiveModel.formatValue(124.0, true, pl))
    assertEquals("6.9", LiveModel.formatValue(124.0, true, en))
    assertEquals("+3", LiveModel.formatDelta(2.6, false, pl))
    assertEquals("−10", LiveModel.formatDelta(-10.0, false, pl))
    assertEquals("0", LiveModel.formatDelta(0.4, false, pl))
    assertEquals("−0,6", LiveModel.formatDelta(-10.0, true, pl))
    assertEquals("0,0", LiveModel.formatDelta(0.5, true, pl))
    assertEquals("mmol/l", LiveModel.unitLabel(true))
  }

  @Test
  fun `strzałka z kierunku, bez kierunku ze zmiany na 5 min`() {
    assertEquals("↘", LiveModel.arrow("FortyFiveDown", null))
    assertEquals("⇊", LiveModel.arrow(null, -12.0))
    assertEquals("↓", LiveModel.arrow(null, -5.0))
    assertEquals("→", LiveModel.arrow(null, 1.9))
    assertEquals("⇈", LiveModel.arrow(null, 10.0))
    assertEquals("", LiveModel.arrow(null, null))
  }

  @Test
  fun `poziomy i nieaktualność`() {
    assertEquals(Level.VERY_LOW, LiveModel.level(53.0))
    assertEquals(Level.LOW, LiveModel.level(69.0))
    assertEquals(Level.IN_RANGE, LiveModel.level(180.0))
    assertEquals(Level.HIGH, LiveModel.level(250.0))
    assertEquals(Level.VERY_HIGH, LiveModel.level(251.0))
    assertFalse(LiveModel.isStale(now - 20 * 60_000L, now))
    assertTrue(LiveModel.isStale(now - 20 * 60_000L - 1, now))
    assertTrue(LiveModel.isStale(null, now))
    assertEquals(0, LiveModel.minutesSince(now + 5_000L, now))
  }

  @Test
  fun `linie powiadomienia`() {
    assertEquals("Zosia 124 → +2 mg/dl", LiveModel.titleLine(person(124.0, now - 60_000L), now, pl, strings))
    assertEquals("Zosia 6,9 → +0,1 mmol/l", LiveModel.titleLine(person(124.0, now - 60_000L, mmol = true), now, pl, strings))
    assertEquals("Zosia 124 mg/dl", LiveModel.titleLine(person(124.0, now, direction = null, delta = null), now, pl, strings))
    assertEquals("Zosia: brak nowych danych od 25 min", LiveModel.titleLine(person(124.0, now - 25 * 60_000L), now, pl, strings))
    assertEquals("Zosia: brak odczytów", LiveModel.titleLine(person(null, null), now, pl, strings))
    assertEquals(
      "⚠ Bardzo niski cukier · Tomek się tym zajmuje",
      LiveModel.alarmLine(person(52.0, now, alarm = LiveAlarm("urgent_low", now, "Tomek")), strings),
    )
    assertEquals("⚠ low", LiveModel.alarmLine(person(65.0, now, alarm = LiveAlarm("low", now, null)), strings))
    assertNull(LiveModel.alarmLine(person(124.0, now), strings))
  }

  @Test
  fun `wiek odczytu i zapasowe odświeżanie`() {
    assertEquals("przed chwilą", strings.ago(0))
    assertEquals("7 min temu", strings.ago(7))
    assertEquals("2 h temu", strings.ago(125))
    assertEquals(5 * 60_000L, LiveModel.fallbackDelayMs(pushActive = true))
    assertEquals(60_000L, LiveModel.fallbackDelayMs(pushActive = false))
  }

  @Test
  fun `nagłówek zgód telefonu dla panelu`() {
    assertEquals("notif=1;battery=0", LiveModel.phoneStateHeader(true, false))
    assertEquals("notif=0;battery=1", LiveModel.phoneStateHeader(false, true))
    // odbiór pushu: sekundy od ostatniego (w dół), bez ujemnych przy przestawionym zegarze; 0 = jeszcze nie było pushu
    assertEquals("notif=1;battery=1;push=12", LiveModel.phoneStateHeader(true, true, pushAt = 1_000_000, now = 1_012_900))
    assertEquals("notif=1;battery=1;push=0", LiveModel.phoneStateHeader(true, true, pushAt = 1_000_000, now = 990_000))
    assertEquals("notif=1;battery=1", LiveModel.phoneStateHeader(true, true, pushAt = 0, now = 1_012_900))
    // wstrzymywanie nieużywanej aplikacji (bez wpisu, gdy nie da się sprawdzić) i liczba widżetów
    assertEquals("notif=1;battery=1;push=12;pause=0;widgets=1", LiveModel.phoneStateHeader(true, true, 1_000_000, 1_012_900, "disabled", 1))
    assertEquals("notif=1;battery=0;pause=1;widgets=0", LiveModel.phoneStateHeader(true, false, unused = "enabled", widgets = 0))
    assertEquals("notif=0;battery=0", LiveModel.phoneStateHeader(false, false, unused = "unavailable"))
  }

  @Test
  fun `wstrzymywanie nieużywanej aplikacji z kodów androidx`() {
    assertEquals("enabled", LiveModel.unusedRestrictionsName(3))
    assertEquals("enabled", LiveModel.unusedRestrictionsName(4))
    assertEquals("enabled", LiveModel.unusedRestrictionsName(5))
    assertEquals("disabled", LiveModel.unusedRestrictionsName(2))
    assertEquals("unavailable", LiveModel.unusedRestrictionsName(1))
    assertEquals("unavailable", LiveModel.unusedRestrictionsName(0))
  }

  @Test
  fun `daty serwera z milisekundami i bez, zły format to null`() {
    assertEquals(now, LiveModel.parseIso("2026-10-10T20:00:00.000Z"))
    assertEquals(now, LiveModel.parseIso("2026-10-10T20:00:00Z"))
    assertNull(LiveModel.parseIso("wczoraj"))
    assertNull(LiveModel.parseIso(null))
  }
}
