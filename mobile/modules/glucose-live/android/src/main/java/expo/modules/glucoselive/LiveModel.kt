package expo.modules.glucoselive

import org.json.JSONObject
import java.text.NumberFormat
import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt

/*
 * Czysta logika podglądu cukru (bez Androida, testy w src/test): odpowiedź GET /v1/app/live → model, formatowanie jak w aplikacji
 * (mobile/src/domain/glucose.ts: wartość, zmiana na 5 min, strzałka, wiek odczytu, poziom) i odstęp zapasowego odświeżenia.
 */

const val MGDL_PER_MMOL = 18.01559
/** odczyt starszy niż 20 min jest „nieaktualny”: szary, z napisem o braku nowych danych (zasada 2 planu) */
const val STALE_MS = 20 * 60_000L
const val MIN_MS = 60_000L
/** odczyty CGM przychodzą co 5 min */
const val READING_EVERY_MS = 5 * 60_000L

enum class Level { VERY_LOW, LOW, IN_RANGE, HIGH, VERY_HIGH }

data class LiveAlarm(val rule: String, val since: Long, val ackedBy: String?)

data class LivePerson(
  val subscriptionId: String,
  val name: String,
  val mmol: Boolean,
  val unreachable: Boolean,
  /** mg/dL */
  val value: Double?,
  val direction: String?,
  val delta5: Double?,
  /** czas odczytu (ms) */
  val at: Long?,
  /** [czas ms, mg/dL], rosnąco */
  val spark: List<Pair<Long, Double>>,
  val alarm: LiveAlarm?,
)

data class LiveSnapshot(val serverTime: Long, val persons: List<LivePerson>)

/** teksty w języku aplikacji (przychodzą z JS przy włączeniu; język aplikacji może być inny niż systemu) */
data class LiveStrings(
  val channelName: String,
  val channelDescription: String,
  val justNow: String,
  /** „{n} min temu” */
  val minAgo: String,
  /** „{n} h temu” */
  val hoursAgo: String,
  /** „Brak nowych danych od {n} min” */
  val noNewData: String,
  val noReadings: String,
  val offline: String,
  val signedOut: String,
  val loading: String,
  val widgetOff: String,
  val per5: String,
  /** nazwy reguł alarmów: urgent_low → „Bardzo niski cukier” … */
  val rules: Map<String, String>,
  /** „{who} się tym zajmuje” */
  val ackedBy: String,
  /** test z panelu WWW: kanał z dźwiękiem, tytuł i treść powiadomienia */
  val testChannelName: String,
  val testTitle: String,
  val testText: String,
  /** alarmy na telefonie (A4): nazwy kanałów w ustawieniach systemu, ekran alarmu i wynik kliknięcia (treść alarmu przychodzi z serwera) */
  val alarmCriticalChannel: String,
  val alarmChannel: String,
  val reminderChannel: String,
  val updateChannel: String,
  val alarmLabel: String,
  val alarmTestLabel: String,
  val alarmSilence: String,
  /** pod przyciskiem „Wycisz ten alarm”: do kiedy */
  val alarmMuteHint: String,
  val alarmOpenApp: String,
  val alarmClose: String,
  val alarmSending: String,
  val alarmFailed: String,
) {
  fun ago(minutes: Int): String = when {
    minutes < 1 -> justNow
    minutes < 60 -> minAgo.replace("{n}", minutes.toString())
    else -> hoursAgo.replace("{n}", (minutes / 60).toString())
  }

  companion object {
    fun fromJson(o: JSONObject): LiveStrings {
      val rules = mutableMapOf<String, String>()
      o.optJSONObject("rules")?.let { r -> r.keys().forEach { k -> rules[k] = r.optString(k) } }
      return LiveStrings(
        channelName = o.optString("channelName", "Glucose"),
        channelDescription = o.optString("channelDescription", ""),
        justNow = o.optString("justNow", "now"),
        minAgo = o.optString("minAgo", "{n} min"),
        hoursAgo = o.optString("hoursAgo", "{n} h"),
        noNewData = o.optString("noNewData", "No new data for {n} min"),
        noReadings = o.optString("noReadings", "No readings"),
        offline = o.optString("offline", "No connection to the server"),
        signedOut = o.optString("signedOut", "Signed out"),
        loading = o.optString("loading", "Loading…"),
        widgetOff = o.optString("widgetOff", ""),
        per5 = o.optString("per5", "/5 min"),
        rules = rules,
        ackedBy = o.optString("ackedBy", "{who}"),
        testChannelName = o.optString("testChannelName", "GlucareHub test"),
        testTitle = o.optString("testTitle", "GlucareHub: test"),
        testText = o.optString("testText", "This phone receives GlucareHub notifications."),
        alarmCriticalChannel = o.optString("alarmCriticalChannel", "Critical alarms"),
        alarmChannel = o.optString("alarmChannel", "Glucose alarms"),
        reminderChannel = o.optString("reminderChannel", "Reminders"),
        updateChannel = o.optString("updateChannel", "Alarm updates"),
        alarmLabel = o.optString("alarmLabel", "ALARM"),
        alarmTestLabel = o.optString("alarmTestLabel", "TEST ALARM"),
        alarmSilence = o.optString("alarmSilence", "Stop the sound"),
        alarmMuteHint = o.optString("alarmMuteHint", "Until this alarm ends: it rings again only after it ends and comes back."),
        alarmOpenApp = o.optString("alarmOpenApp", "Open the app"),
        alarmClose = o.optString("alarmClose", "Close"),
        alarmSending = o.optString("alarmSending", "Sending…"),
        alarmFailed = o.optString("alarmFailed", "Not sent. Check the internet and try again."),
      )
    }
  }
}

object LiveModel {
  private val ARROWS = mapOf(
    "DoubleUp" to "⇈", "SingleUp" to "↑", "FortyFiveUp" to "↗", "Flat" to "→",
    "FortyFiveDown" to "↘", "SingleDown" to "↓", "DoubleDown" to "⇊",
  )

  /** odpowiedź GET /v1/app/live; nazwa osoby jak w aplikacji: subdomena z wielkiej litery */
  fun parse(json: String): LiveSnapshot {
    val o = JSONObject(json)
    val items = o.optJSONArray("items")
    val persons = mutableListOf<LivePerson>()
    if (items != null) {
      for (i in 0 until items.length()) {
        val it = items.getJSONObject(i)
        val cur = it.optJSONObject("current")
        val sparkArr = it.optJSONArray("spark")
        val spark = mutableListOf<Pair<Long, Double>>()
        if (sparkArr != null) {
          for (j in 0 until sparkArr.length()) {
            val p = sparkArr.getJSONArray(j)
            spark.add(p.getLong(0) to p.getDouble(1))
          }
        }
        val al = it.optJSONObject("alarm")
        persons.add(
          LivePerson(
            subscriptionId = it.optString("subscriptionId"),
            name = personName(it.optString("subdomain")),
            mmol = it.optString("units") == "mmol",
            unreachable = it.optBoolean("unreachable", false),
            value = cur?.optDouble("value")?.takeUnless { v -> v.isNaN() },
            direction = cur?.let { c -> if (c.isNull("direction")) null else c.optString("direction") },
            delta5 = cur?.let { c -> if (c.isNull("delta5")) null else c.optDouble("delta5").takeUnless { v -> v.isNaN() } },
            at = cur?.optString("at")?.let { s -> parseIso(s) },
            spark = spark,
            alarm = al?.let { a ->
              LiveAlarm(a.optString("rule"), parseIso(a.optString("since")) ?: 0L, if (a.isNull("ackedBy")) null else a.optString("ackedBy"))
            },
          ),
        )
      }
    }
    return LiveSnapshot(parseIso(o.optString("serverTime")) ?: 0L, persons)
  }

  fun personName(subdomain: String): String = subdomain.replaceFirstChar { it.titlecase(Locale.ROOT) }

  /**
   * ISO 8601 z serwera (`toISOString()`: `2026-10-10T20:00:00.000Z`) → ms; null, gdy nie da się odczytać.
   * Bez java.time: aplikacja działa od Androida 7.0 (API 24), a java.time jest dopiero od API 26.
   */
  fun parseIso(s: String?): Long? {
    if (s.isNullOrEmpty()) return null
    for (pattern in listOf("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", "yyyy-MM-dd'T'HH:mm:ss'Z'")) {
      val f = SimpleDateFormat(pattern, Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC"); isLenient = false }
      try {
        return f.parse(s)?.time
      } catch (e: ParseException) {
        // następny wzorzec
      }
    }
    return null
  }

  /** strzałka kierunku; bez kierunku – z zmiany na 5 min (progi jak w aplikacji) */
  fun arrow(direction: String?, delta5: Double?): String {
    direction?.let { d -> ARROWS[d]?.let { return it } }
    val d = delta5 ?: return ""
    return when {
      d <= -10 -> "⇊"
      d <= -5 -> "↓"
      d <= -2 -> "↘"
      d < 2 -> "→"
      d < 5 -> "↗"
      d < 10 -> "↑"
      else -> "⇈"
    }
  }

  fun formatValue(mgdl: Double, mmol: Boolean, locale: Locale): String =
    if (mmol) oneDecimal(locale).format(mgdl / MGDL_PER_MMOL) else mgdl.roundToInt().toString()

  /** zmiana na 5 min w jednostce osoby („+3”, „−0,4”); zero bez znaku */
  fun formatDelta(d: Double, mmol: Boolean, locale: Locale): String {
    val v = if (mmol) d / MGDL_PER_MMOL else d.roundToInt().toDouble()
    val absText = if (mmol) oneDecimal(locale).format(abs(v)) else abs(v).roundToInt().toString()
    val zero = if (mmol) abs(v) < 0.05 else v == 0.0
    return if (zero) absText else (if (v > 0) "+" else "−") + absText
  }

  fun unitLabel(mmol: Boolean) = if (mmol) "mmol/l" else "mg/dl"

  /** pełne minuty od odczytu, nigdy ujemne */
  fun minutesSince(at: Long, now: Long): Int = max(0, ((now - at) / MIN_MS).toInt())

  fun isStale(at: Long?, now: Long): Boolean = at == null || now - at > STALE_MS

  /** progi pasm czasu w zakresie (54 / 70 / 180 / 250 mg/dL), jak w aplikacji */
  fun level(mgdl: Double): Level = when {
    mgdl < 54 -> Level.VERY_LOW
    mgdl < 70 -> Level.LOW
    mgdl <= 180 -> Level.IN_RANGE
    mgdl <= 250 -> Level.HIGH
    else -> Level.VERY_HIGH
  }

  /**
   * Zapasowe odświeżenie, gdy push nie przyjdzie: z Firebase co 5 min (serwer i tak budzi telefon po każdym odczycie i co 15 min pulsem),
   * bez Firebase co minutę (jedyny sposób; system i tak grupuje takie budzenia, gdy telefon śpi).
   */
  fun fallbackDelayMs(pushActive: Boolean): Long = if (pushActive) READING_EVERY_MS else MIN_MS

  /**
   * nagłówek X-GH-Phone przy pobraniu danych: panel WWW pokazuje, czy telefon ma zgodę na powiadomienia i pracę bez oszczędzania baterii,
   * kiedy dotarł ostatni push (`push` = ile sekund temu; serwer zapisuje to w swoim czasie, więc zegar telefonu nie ma znaczenia),
   * czy Android wstrzyma nieużywaną aplikację (`pause`, z unusedRestrictionsName; bez wpisu, gdy nie da się sprawdzić) i ile jest widżetów
   */
  fun phoneStateHeader(
    notifications: Boolean, batteryUnrestricted: Boolean, pushAt: Long = 0, now: Long = 0, unused: String? = null, widgets: Int? = null,
  ): String {
    val parts = mutableListOf("notif=${if (notifications) 1 else 0}", "battery=${if (batteryUnrestricted) 1 else 0}")
    if (pushAt > 0) parts += "push=${((now - pushAt) / 1000).coerceIn(0, 999_999_999)}"
    when (unused) {
      "enabled" -> parts += "pause=1"
      "disabled" -> parts += "pause=0"
    }
    if (widgets != null) parts += "widgets=${widgets.coerceIn(0, 99)}"
    return parts.joinToString(";")
  }

  /**
   * „Wstrzymaj aktywność aplikacji, jeśli nie jest używana” (PackageManagerCompat.getUnusedAppRestrictionsStatus): po kilku miesiącach bez otwierania
   * Android odbiera aplikacji zgody i ją usypia, a push z tłem nie liczy się jako używanie. Kody androidx: 3 API_30_BACKPORT, 4 API_30, 5 API_31 = włączone,
   * 2 DISABLED = wyłączone, 0 ERROR i 1 FEATURE_NOT_AVAILABLE = nie da się sprawdzić.
   */
  fun unusedRestrictionsName(code: Int): String = when (code) {
    3, 4, 5 -> "enabled"
    2 -> "disabled"
    else -> "unavailable"
  }

  /** wiersz osoby do powiadomienia: „Zosia 124 → +2 mg/dl” albo „Zosia: brak nowych danych od 25 min” (wiek świeżego odczytu pokazuje sam system: setWhen) */
  fun titleLine(p: LivePerson, now: Long, locale: Locale, s: LiveStrings): String {
    val v = p.value
    val at = p.at
    if (v == null || at == null) return "${p.name}: ${s.noReadings}"
    if (isStale(at, now)) return "${p.name}: ${s.noNewData.replace("{n}", minutesSince(at, now).toString())}"
    val parts = mutableListOf(p.name, formatValue(v, p.mmol, locale))
    val arrow = arrow(p.direction, p.delta5)
    if (arrow.isNotEmpty()) parts.add(arrow)
    p.delta5?.let { parts.add(formatDelta(it, p.mmol, locale)) }
    parts.add(unitLabel(p.mmol))
    return parts.joinToString(" ")
  }

  /** linia alarmu osoby: „⚠ Bardzo niski cukier · Tomek się tym zajmuje” */
  fun alarmLine(p: LivePerson, s: LiveStrings): String? {
    val a = p.alarm ?: return null
    val rule = s.rules[a.rule] ?: a.rule
    return "⚠ $rule" + (a.ackedBy?.let { " · " + s.ackedBy.replace("{who}", it) } ?: "")
  }

  private fun oneDecimal(locale: Locale): NumberFormat =
    NumberFormat.getNumberInstance(locale).apply {
      minimumFractionDigits = 1
      maximumFractionDigits = 1
    }
}
