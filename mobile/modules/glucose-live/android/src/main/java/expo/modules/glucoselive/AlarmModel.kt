package expo.modules.glucoselive

import org.json.JSONObject
import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone

/*
 * Czysta logika alarmów na telefonie (A4, bez Androida, testy w src/test): wiadomość FCM `t=alarm` z serwera (alerts.ts › appAlarmData / appNoteData)
 * → model, wybór kanału powiadomień, treść zapytań „Zajmuję się” / „Drzemka” (POST /v1/alerts/act) i potwierdzenia odbioru (POST /v1/app/receipt).
 */

/** kanały powiadomień alarmów: ID z wersją, bo po utworzeniu nie da się zmienić dźwięku kanału */
object AlarmChannels {
  /** bardzo niski cukier i brak danych: dźwięk budzika w pętli aż do reakcji, pełny ekran na blokadzie */
  const val CRITICAL = "gh_alarm_critical_v1"
  /** pozostałe alarmy z przyciskami i alarm testowy: dźwięk budzika raz, pełny ekran */
  const val ALARM = "gh_alarm_v1"
  /** sensor się kończy, niska bateria telefonu: zwykłe powiadomienie */
  const val REMINDER = "gh_reminder_v1"
  /** „X zajmuje się”, koniec alarmu, raport z nocy, wynik kliknięcia: cicho */
  const val UPDATE = "gh_update_v1"
}

data class AlarmMessage(
  /** `alarm`, `test`, `resolved` albo `note` */
  val kind: String,
  /** `critical`, `alarm`, `reminder` albo `update` */
  val level: String,
  /** id alarmu na serwerze (alert_log) */
  val id: String,
  /** klucz epizodu: tag powiadomienia (powtórzenia, notki i koniec alarmu podmieniają to samo powiadomienie) */
  val key: String,
  val rule: String,
  val title: String,
  val body: String,
  val locale: String,
  /** czas alarmu (ms) albo 0 */
  val at: Long,
  /** token akcji (jak przycisk Web Push) i adresy serwera; puste przy notkach */
  val token: String,
  val act: String,
  val receipt: String,
  /** id tego telefonu na serwerze (potwierdzenie odbioru) */
  val dev: String,
  /** etykiety przycisków w języku odbiorcy; puste = bez przycisków (np. przypomnienie o sensorze) */
  val ack: String,
  val snooze: String,
  /** „Wycisz ten alarm” (do końca epizodu, zapis na serwerze); puste = ten alarm nie da się wyciszyć (bardzo niski cukier, brak danych) */
  val mute: String = "",
) {
  /** prawdziwy alarm albo test: dzwoni (kanał alarmowy), ma pełny ekran i potwierdza odbiór */
  val ringing: Boolean get() = (kind == "alarm" || kind == "test") && (level == "critical" || level == "alarm")
  /** dźwięk w pętli aż do reakcji: tylko prawdziwy alarm krytyczny */
  val insistent: Boolean get() = kind == "alarm" && level == "critical"
  val hasButtons: Boolean get() = (kind == "alarm" || kind == "test") && token.isNotEmpty() && act.isNotEmpty() && ack.isNotEmpty()
  val canMute: Boolean get() = hasButtons && mute.isNotEmpty()
  val wantsReceipt: Boolean get() = (kind == "alarm" || kind == "test") && token.isNotEmpty() && receipt.isNotEmpty() && dev.isNotEmpty()

  val channel: String
    get() = when {
      kind == "alarm" && level == "critical" -> AlarmChannels.CRITICAL
      ringing -> AlarmChannels.ALARM
      (kind == "alarm" || kind == "test") && level == "reminder" -> AlarmChannels.REMINDER
      else -> AlarmChannels.UPDATE
    }

  fun toJson(): String = JSONObject()
    .put("kind", kind).put("level", level).put("id", id).put("key", key).put("rule", rule).put("title", title).put("body", body)
    .put("locale", locale).put("at", at).put("token", token).put("act", act).put("receipt", receipt).put("dev", dev)
    .put("ack", ack).put("snooze", snooze).put("mute", mute)
    .toString()

  companion object {
    fun fromJson(json: String?): AlarmMessage? {
      if (json.isNullOrEmpty()) return null
      return runCatching {
        val o = JSONObject(json)
        AlarmMessage(
          kind = o.getString("kind"), level = o.optString("level"), id = o.getString("id"), key = o.getString("key"), rule = o.optString("rule"),
          title = o.optString("title"), body = o.optString("body"), locale = o.optString("locale", "pl"), at = o.optLong("at"),
          token = o.optString("token"), act = o.optString("act"), receipt = o.optString("receipt"), dev = o.optString("dev"),
          ack = o.optString("ack"), snooze = o.optString("snooze"), mute = o.optString("mute"),
        )
      }.getOrNull()
    }
  }
}

object AlarmModel {
  private val KINDS = setOf("alarm", "test", "resolved", "note")

  /** wiadomość FCM → alarm; inna wiadomość (np. `t=live`) albo bez id / klucza / tytułu – null */
  fun parse(data: Map<String, String>): AlarmMessage? {
    if (data["t"] != "alarm") return null
    val kind = data["kind"] ?: return null
    if (kind !in KINDS) return null
    val id = data["id"]?.takeIf { it.isNotEmpty() } ?: return null
    val key = data["key"]?.takeIf { it.isNotEmpty() } ?: return null
    val title = data["title"]?.takeIf { it.isNotEmpty() } ?: return null
    return AlarmMessage(
      kind = kind, level = data["level"] ?: "update", id = id, key = key, rule = data["rule"] ?: "", title = title, body = data["body"] ?: "",
      locale = data["locale"] ?: "pl", at = parseIso(data["at"]), token = data["token"] ?: "", act = data["act"] ?: "", receipt = data["receipt"] ?: "",
      dev = data["dev"] ?: "", ack = data["ack"] ?: "", snooze = data["snooze"] ?: "", mute = data["mute"] ?: "",
    )
  }

  /** ISO 8601 z serwera (`2026-10-10T21:47:00.000Z`) → ms; bez java.time (minSdk 24) */
  fun parseIso(s: String?): Long {
    if (s.isNullOrEmpty()) return 0
    val f = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
    return try {
      f.parse(s)?.time ?: 0
    } catch (e: ParseException) {
      0
    }
  }

  /** POST /v1/alerts/act: `ack` (Zajmuję się), `snooze` (Drzemka), `mute` (Wycisz ten alarm – do końca epizodu), `undo` (Cofnij) */
  fun actBody(m: AlarmMessage, action: String): String = JSONObject().put("token", m.token).put("action", action).toString()

  /** POST /v1/app/receipt; `shown` = alarm jest na ekranie (false: powiadomienia albo kanał wyłączone – serwer od razu wysyła zapas) */
  fun receiptBody(m: AlarmMessage, shown: Boolean): String = JSONObject().put("token", m.token).put("device", m.dev).put("shown", shown).toString()

  /** odpowiedź POST /v1/alerts/act: `ok` i komunikat w języku konta (np. „Zapisane: zajmujesz się tym”); zła odpowiedź – null */
  fun actResult(json: String?): Pair<Boolean, String>? {
    if (json.isNullOrEmpty()) return null
    return runCatching {
      val o = JSONObject(json)
      o.getBoolean("ok") to o.optString("message")
    }.getOrNull()
  }

  /** stały numer powiadomienia dla klucza epizodu (tag + numer: podmiana tego samego powiadomienia) */
  const val NOTIFICATION_ID = 5100
}
