package expo.modules.glucoselive

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AlarmModelTest {
  private val critical = mapOf(
    "t" to "alarm", "v" to "1", "kind" to "alarm", "level" to "critical", "id" to "42", "key" to "a-inst-urgent_low", "rule" to "urgent_low",
    "title" to "🔴 Zosia: bardzo niski cukier 50 mg/dL ↘", "body" to "Od 21:47", "locale" to "pl", "at" to "2026-10-10T19:47:00.000Z",
    "token" to "v1.42.ch.123.sig", "act" to "https://api.example.test/v1/alerts/act", "receipt" to "https://api.example.test/v1/app/receipt",
    "dev" to "dev-1", "ack" to "✋ Zajmuję się (30 min)", "snooze" to "😴 Drzemka 15 min",
  )

  @Test
  fun `alarm krytyczny dzwoni w petli, ma przyciski i potwierdza odbior`() {
    val m = AlarmModel.parse(critical)!!
    assertEquals("a-inst-urgent_low", m.key)
    assertEquals(AlarmChannels.CRITICAL, m.channel)
    assertTrue(m.ringing)
    assertTrue(m.insistent)
    assertTrue(m.hasButtons)
    assertTrue(m.wantsReceipt)
    assertEquals(1791661620000L, m.at)
  }

  @Test
  fun `inne poziomy wybieraja swoje kanaly i zachowanie`() {
    val low = AlarmModel.parse(critical + mapOf("level" to "alarm", "rule" to "low"))!!
    assertEquals(AlarmChannels.ALARM, low.channel)
    assertTrue(low.ringing)
    assertFalse(low.insistent)
    val test = AlarmModel.parse(critical + mapOf("kind" to "test", "level" to "alarm", "key" to "test-42"))!!
    assertEquals(AlarmChannels.ALARM, test.channel)
    assertFalse(test.insistent) // test dzwoni raz, nie w pętli
    val sensor = AlarmModel.parse(critical + mapOf("level" to "reminder", "rule" to "sensor_ending", "ack" to "", "snooze" to ""))!!
    assertEquals(AlarmChannels.REMINDER, sensor.channel)
    assertFalse(sensor.ringing)
    assertFalse(sensor.hasButtons)
    val resolved = AlarmModel.parse(critical + mapOf("kind" to "resolved", "level" to "update"))!!
    assertEquals(AlarmChannels.UPDATE, resolved.channel)
    assertFalse(resolved.ringing)
    assertFalse(resolved.wantsReceipt)
    val note = AlarmModel.parse(mapOf("t" to "alarm", "kind" to "note", "level" to "update", "id" to "42", "key" to "a-inst-urgent_low", "title" to "Tomek zajmuje się"))!!
    assertEquals(AlarmChannels.UPDATE, note.channel)
    assertFalse(note.hasButtons)
  }

  @Test
  fun `wiadomosc bez typu alarmu, id, klucza albo tytulu jest pomijana`() {
    assertNull(AlarmModel.parse(critical + mapOf("t" to "live")))
    assertNull(AlarmModel.parse(critical + mapOf("kind" to "call")))
    assertNull(AlarmModel.parse(critical - "id"))
    assertNull(AlarmModel.parse(critical - "key"))
    assertNull(AlarmModel.parse(critical + mapOf("title" to "")))
    assertEquals(0L, AlarmModel.parseIso("wczoraj"))
  }

  @Test
  fun `tresc zapytan i odpowiedz serwera`() {
    val m = AlarmModel.parse(critical)!!
    val act = JSONObject(AlarmModel.actBody(m, "ack"))
    assertEquals("v1.42.ch.123.sig", act.getString("token"))
    assertEquals("ack", act.getString("action"))
    val r = JSONObject(AlarmModel.receiptBody(m, shown = true))
    assertEquals("dev-1", r.getString("device"))
    assertEquals(true, r.getBoolean("shown"))
    assertEquals(false, JSONObject(AlarmModel.receiptBody(m, shown = false)).getBoolean("shown"))
    assertEquals(true to "Zapisane", AlarmModel.actResult("""{"ok":true,"reason":"acked","message":"Zapisane"}"""))
    assertEquals(false to "Już zapisane", AlarmModel.actResult("""{"ok":false,"reason":"already","message":"Już zapisane"}"""))
    assertNull(AlarmModel.actResult("<html>"))
    assertNull(AlarmModel.actResult(null))
  }

  @Test
  fun `Wycisz ten alarm tylko z etykieta z serwera (bez bardzo niskiego cukru i braku danych)`() {
    assertFalse(AlarmModel.parse(critical)!!.canMute)
    val low = AlarmModel.parse(critical + mapOf("level" to "alarm", "rule" to "low", "mute" to "🔕 Wycisz ten alarm"))!!
    assertTrue(low.canMute)
    assertEquals("🔕 Wycisz ten alarm", low.mute)
    assertEquals("mute", JSONObject(AlarmModel.actBody(low, "mute")).getString("action"))
    assertEquals(low, AlarmMessage.fromJson(low.toJson()))
    // bez tokenu akcji przycisk i tak nie ma czego wysłać
    assertFalse(AlarmModel.parse(critical + mapOf("level" to "alarm", "mute" to "🔕 Wycisz", "token" to ""))!!.canMute)
    // stara wersja aplikacji zapisana w intencji (bez pola) – bez wyciszania
    assertEquals("", AlarmMessage.fromJson(JSONObject(low.toJson()).apply { remove("mute") }.toString())!!.mute)
  }

  @Test
  fun `alarm przechodzi przez intencje bez strat`() {
    val m = AlarmModel.parse(critical)!!
    assertEquals(m, AlarmMessage.fromJson(m.toJson()))
    assertNull(AlarmMessage.fromJson("{}"))
    assertNull(AlarmMessage.fromJson(null))
  }
}
