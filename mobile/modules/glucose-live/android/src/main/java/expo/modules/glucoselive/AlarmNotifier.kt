package expo.modules.glucoselive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.graphics.drawable.IconCompat
import java.util.concurrent.Executors

/**
 * Alarmy na telefonie (plan-mobile.md A4): powiadomienie z treścią z serwera (osoba, reguła, wartość cukru), dźwięk budzika (strumień alarmów: gra też przy
 * wyciszonym dzwonku, a „Nie przeszkadzać” zwykle przepuszcza alarmy), pełny ekran na blokadzie (AlarmActivity), przyciski „Zajmuję się” / „Drzemka”
 * bez otwierania aplikacji (POST /v1/alerts/act z tokenem z treści) i potwierdzenie odbioru (POST /v1/app/receipt). Jeden epizod = jedno powiadomienie
 * (tag = klucz epizodu): powtórzenie, „X zajmuje się” i koniec alarmu podmieniają je, a cicha podmiana kończy dzwonienie.
 */
object AlarmNotifier {
  private val executor = Executors.newSingleThreadExecutor()
  const val EXTRA_ALARM = "gh_alarm"
  const val EXTRA_ACTION = "gh_action"
  const val EXTRA_STATUS = "gh_status"

  /** kanały w języku aplikacji; ponowne utworzenie odświeża nazwy (dźwięku istniejącego kanału system i tak nie zmienia) */
  fun ensureChannels(ctx: Context, s: LiveStrings) {
    if (Build.VERSION.SDK_INT < 26) return
    val nm = ctx.getSystemService(NotificationManager::class.java)
    val alarmSound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    val alarmAudio = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
    val critical = NotificationChannel(AlarmChannels.CRITICAL, s.alarmCriticalChannel, NotificationManager.IMPORTANCE_HIGH).apply {
      setSound(alarmSound, alarmAudio)
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 800, 400, 800, 400, 800)
      enableLights(true)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    val alarm = NotificationChannel(AlarmChannels.ALARM, s.alarmChannel, NotificationManager.IMPORTANCE_HIGH).apply {
      setSound(alarmSound, alarmAudio)
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 500, 300, 500)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    val reminder = NotificationChannel(AlarmChannels.REMINDER, s.reminderChannel, NotificationManager.IMPORTANCE_DEFAULT).apply {
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    val update = NotificationChannel(AlarmChannels.UPDATE, s.updateChannel, NotificationManager.IMPORTANCE_LOW).apply {
      setSound(null, null)
      enableVibration(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    nm.createNotificationChannels(listOf(critical, alarm, reminder, update))
  }

  /**
   * Wiadomość z serwera (wątek roboczy Firebase): powiadomienie, ekran alarmu albo jego zamknięcie, potem potwierdzenie odbioru z tym, czy alarm jest na
   * ekranie. Wyłączone powiadomienia aplikacji albo kanał alarmów = „nie pokazany”: serwer wysyła wtedy od razu Telegram i SMS tej osoby (zapas).
   */
  fun onPush(ctx: Context, data: Map<String, String>) {
    val m = AlarmModel.parse(data) ?: return
    val s = LiveRenderer.strings(LiveStore(ctx))
    ensureChannels(ctx, s)
    if (m.kind == "resolved" || m.kind == "note") AlarmActivity.closeIfShowing(m.key)
    val shown = show(ctx, m, s, quiet = !m.ringing, status = null)
    if (m.wantsReceipt) LiveApi.postJson(m.receipt, AlarmModel.receiptBody(m, shown), userAgent(ctx))
  }

  /**
   * Powiadomienie alarmu. `quiet` = ta sama treść bez dźwięku (po „Wycisz”, w trakcie wysyłki i po błędzie); `status` = dopisek pod treścią
   * („Wysyłam…”, „Nie udało się wysłać…”). Alarm dzwoniący ma pełny ekran (na blokadzie otwiera AlarmActivity) i przyciski. Zwraca, czy powiadomienie
   * jest na ekranie (post).
   */
  fun show(ctx: Context, m: AlarmMessage, s: LiveStrings, quiet: Boolean, status: String?): Boolean {
    val channel = if (quiet && m.ringing) AlarmChannels.UPDATE else m.channel
    val text = listOf(m.body, status ?: "").filter { it.isNotEmpty() }.joinToString("\n")
    val b = NotificationCompat.Builder(ctx, channel)
      // własna grupa epizodu: Android 15+ łączy niegrupowane powiadomienia aplikacji w jedną grupę systemową i dołącza je do niej po cichu
      // (bez dźwięku i bez pełnego ekranu) – alarm nie może tam trafić
      .setGroup(groupOf(m))
      .setSmallIcon(IconCompat.createWithBitmap(LiveRenderer.valueIcon(if (m.ringing) "!" else "i", false)))
      .setColor(if (m.level == "critical" || m.level == "alarm") 0xFFB42A2A.toInt() else 0xFF0E6B5E.toInt())
      .setContentTitle(m.title)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(activityIntent(ctx, m, quiet = false))
      .setAutoCancel(!m.ringing)
      .setOnlyAlertOnce(quiet)
      .setSilent(quiet)
    if (text.isNotEmpty()) b.setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
    if (m.at > 0) b.setWhen(m.at).setShowWhen(true)
    if (m.ringing) {
      b.setCategory(NotificationCompat.CATEGORY_ALARM).setPriority(NotificationCompat.PRIORITY_MAX).setOngoing(true)
      if (!quiet) b.setFullScreenIntent(activityIntent(ctx, m, quiet = false), true)
    } else {
      b.setCategory(if (m.level == "reminder") NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_STATUS)
    }
    // najwyżej trzy przyciski (Android): alarm, który da się wyciszyć (niski, wysoki…), dzwoni raz, więc trzeci to „Wycisz ten alarm” (serwer); krytyczny
    // (bez wyciszania, dźwięk w pętli) ma „Wycisz dźwięk” (tylko ten telefon)
    if (m.hasButtons) {
      b.addAction(0, m.ack, actionIntent(ctx, m, "ack"))
      if (m.snooze.isNotEmpty()) b.addAction(0, m.snooze, actionIntent(ctx, m, "snooze"))
      if (m.canMute) b.addAction(0, m.mute, actionIntent(ctx, m, "mute"))
      else if (m.ringing && !quiet) b.addAction(0, s.alarmSilence, actionIntent(ctx, m, "silence"))
    }
    val n = b.build()
    if (m.insistent && !quiet) n.flags = n.flags or Notification.FLAG_INSISTENT
    return post(ctx, m.key, n)
  }

  /** wynik kliknięcia z serwera („Zapisane: zajmujesz się tym…”): cicho, w miejscu alarmu; znika po dotknięciu */
  fun showDone(ctx: Context, m: AlarmMessage, message: String) {
    val n = NotificationCompat.Builder(ctx, AlarmChannels.UPDATE)
      .setGroup(groupOf(m))
      .setSmallIcon(IconCompat.createWithBitmap(LiveRenderer.valueIcon("✓", false)))
      .setColor(0xFF0E6B5E.toInt())
      .setContentTitle(message.ifEmpty { m.title })
      .setContentText(if (message.isEmpty()) m.body else m.title)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setContentIntent(launchApp(ctx))
      .setAutoCancel(true)
      .setSilent(true)
      .build()
    post(ctx, m.key, n)
  }

  /**
   * Akcja z przycisku powiadomienia albo ekranu alarmu (blokujące: sieć, wątek tła). `silence` – tylko cisza; `ack` / `snooze` / `mute` – zapis na serwerze,
   * w trakcie „Wysyłam…”, potem wynik serwera albo – bez sieci – alarm zostaje (cicho) z dopiskiem o błędzie i przyciskami do ponowienia.
   * Zwraca komunikat dla ekranu alarmu albo null, gdy się nie udało.
   */
  fun perform(ctx: Context, m: AlarmMessage, action: String): String? {
    val s = LiveRenderer.strings(LiveStore(ctx))
    ensureChannels(ctx, s)
    if (action == "silence") {
      show(ctx, m, s, quiet = true, status = null)
      return ""
    }
    show(ctx, m, s, quiet = true, status = s.alarmSending)
    val (code, body) = LiveApi.postJson(m.act, AlarmModel.actBody(m, action), userAgent(ctx))
    val res = if (code in 200..299) AlarmModel.actResult(body) else null
    if (res == null) {
      show(ctx, m, s, quiet = true, status = s.alarmFailed)
      return null
    }
    showDone(ctx, m, res.second)
    return res.second
  }

  fun performAsync(ctx: Context, m: AlarmMessage, action: String, done: (String?) -> Unit) {
    val app = ctx.applicationContext
    executor.execute {
      val out = runCatching { perform(app, m, action) }.getOrNull()
      done(out)
    }
  }

  /** grupa jednego epizodu (bez podsumowania): system pokazuje ją jak zwykłe powiadomienie i nie dokleja jej do swojej cichej grupy */
  private fun groupOf(m: AlarmMessage) = "gh_alarm:${m.key}"

  fun activityIntent(ctx: Context, m: AlarmMessage, quiet: Boolean): PendingIntent {
    val i = Intent(ctx, AlarmActivity::class.java)
      .putExtra(EXTRA_ALARM, m.toJson())
      .putExtra(EXTRA_STATUS, if (quiet) "quiet" else "")
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, "open:${m.key}".hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun actionIntent(ctx: Context, m: AlarmMessage, action: String): PendingIntent {
    val i = Intent(ctx, AlarmActionReceiver::class.java).putExtra(EXTRA_ALARM, m.toJson()).putExtra(EXTRA_ACTION, action)
    return PendingIntent.getBroadcast(ctx, "$action:${m.key}".hashCode(), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  fun launchApp(ctx: Context): PendingIntent? {
    val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, 1, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /**
   * Telefon wylogowany albo odłączony od rodziny (B8): alarmy na ekranie znikają. Ich przyciski niosą token akcji ważny do 48 h, więc działałyby dalej,
   * choć telefon nie należy już do rodziny; usunięte powiadomienie kończy też dzwonienie.
   */
  fun clearAll(ctx: Context) {
    val nm = ctx.getSystemService(NotificationManager::class.java) ?: return
    for (sb in nm.activeNotifications) if (sb.id == AlarmModel.NOTIFICATION_ID) nm.cancel(sb.tag, sb.id)
  }

  /** true = powiadomienie jest na ekranie: aplikacja ma zgodę na powiadomienia, a jego kanał nie jest wyłączony (wtedy system przyjmuje je po cichu i nie pokazuje) */
  @Suppress("MissingPermission")
  private fun post(ctx: Context, key: String, n: Notification): Boolean {
    val nm = NotificationManagerCompat.from(ctx)
    if (!nm.areNotificationsEnabled()) return false
    return try {
      nm.notify(key, AlarmModel.NOTIFICATION_ID, n)
      !channelOff(ctx, n)
    } catch (e: SecurityException) {
      // zgoda na powiadomienia cofnięta w trakcie
      false
    }
  }

  /** kanał tego powiadomienia wyłączony w ustawieniach telefonu (Android 8+) */
  private fun channelOff(ctx: Context, n: Notification): Boolean {
    if (Build.VERSION.SDK_INT < 26) return false
    val ch = ctx.getSystemService(NotificationManager::class.java)?.getNotificationChannel(n.channelId) ?: return false
    return ch.importance == NotificationManager.IMPORTANCE_NONE
  }

  fun userAgent(ctx: Context): String {
    val v = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"
    return "GlucareHub-Android/$v (alarm)"
  }
}

/** przycisk w powiadomieniu alarmu: „Zajmuję się”, „Drzemka”, „Wycisz ten alarm” albo „Wycisz dźwięk” – bez otwierania aplikacji */
class AlarmActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val m = AlarmMessage.fromJson(intent.getStringExtra(AlarmNotifier.EXTRA_ALARM)) ?: return
    val action = intent.getStringExtra(AlarmNotifier.EXTRA_ACTION) ?: return
    if (action != "silence") AlarmActivity.closeIfShowing(m.key)
    val pending = goAsync()
    AlarmNotifier.performAsync(context, m, action) { pending.finish() }
  }
}
