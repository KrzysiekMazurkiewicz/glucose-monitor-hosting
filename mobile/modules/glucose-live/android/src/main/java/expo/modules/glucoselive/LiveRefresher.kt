package expo.modules.glucoselive

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.PackageManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Jedno odświeżenie podglądu: GET /v1/app/live → zapis → powiadomienie i widżety → zapasowy termin następnego odświeżenia.
 * Wyzwalacze: push z Firebase (serwer po każdym odczycie i co 15 min), zapasowy budzik, włączenie z aplikacji, restart telefonu, aktualizacja widżetu.
 */
object LiveRefresher {
  private val executor = Executors.newSingleThreadExecutor()
  private val lock = Any()

  fun refreshAsync(ctx: Context, done: (() -> Unit)? = null) {
    val app = ctx.applicationContext
    executor.execute {
      try {
        refresh(app)
      } finally {
        done?.invoke()
      }
    }
  }

  /** blokujące (sieć): tylko z wątku tła; jedno naraz */
  fun refresh(ctx: Context) = synchronized(lock) {
    val store = LiveStore(ctx)
    val now = System.currentTimeMillis()
    if (!store.enabled) {
      LiveScheduler.cancel(ctx)
      LiveRenderer.render(ctx, store, now)
      return@synchronized
    }
    val api = store.apiUrl
    val token = store.token
    if (api == null || token == null) {
      stopSignedOut(ctx, store)
      return@synchronized
    }
    when (val r = LiveApi.fetch(api, token, store.etag, userAgent(ctx), phoneState(ctx, store))) {
      is LiveFetch.Ok -> {
        store.lastJson = r.body
        store.etag = r.etag
        store.fetchedAt = now
        store.lastError = null
      }
      LiveFetch.NotModified -> {
        store.fetchedAt = now
        store.lastError = null
      }
      is LiveFetch.SignedOut -> {
        stopSignedOut(ctx, store)
        return@synchronized
      }
      is LiveFetch.Failed -> store.lastError = "offline"
    }
    LiveRenderer.render(ctx, store, System.currentTimeMillis())
    LiveScheduler.schedule(ctx, LiveModel.fallbackDelayMs(pushActive = now - store.pushAt < 20 * MIN_MS))
  }

  private fun stopSignedOut(ctx: Context, store: LiveStore) {
    store.enabled = false
    store.lastError = "signed_out"
    store.lastJson = null
    store.etag = null
    store.token = null
    LiveScheduler.cancel(ctx)
    LiveRenderer.signedOut(ctx, store)
  }

  /** zgody telefonu, odbiór ostatniego pushu, wstrzymywanie nieużywanej aplikacji i widżety dla panelu WWW (nagłówek X-GH-Phone); tylko z wątku tła */
  private fun phoneState(ctx: Context, store: LiveStore): String {
    val notif = NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    val battery = ctx.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(ctx.packageName) ?: false
    // na Androidzie 6–10 odpowiada usługa Sklepu Play (wynik przez wątek główny): krótkie czekanie, bez odpowiedzi – pomijamy
    val unused = runCatching { LiveModel.unusedRestrictionsName(PackageManagerCompat.getUnusedAppRestrictionsStatus(ctx).get(2, TimeUnit.SECONDS)) }.getOrNull()
    val widgets = runCatching { AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, GlucoseWidgetProvider::class.java)).size }.getOrNull()
    return LiveModel.phoneStateHeader(notif, battery, store.pushAt, System.currentTimeMillis(), unused, widgets)
  }

  private fun userAgent(ctx: Context): String {
    val v = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: "?"
    return "GlucareHub-Android/$v (live)"
  }
}

/** zapasowy budzik (bez uprawnienia do dokładnych alarmów: system może go przesunąć, gdy telefon śpi) */
object LiveScheduler {
  private const val ACTION_TICK = "expo.modules.glucoselive.TICK"

  private fun intent(ctx: Context): PendingIntent =
    PendingIntent.getBroadcast(
      ctx, 0, Intent(ctx, LiveAlarmReceiver::class.java).setAction(ACTION_TICK),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

  fun schedule(ctx: Context, delayMs: Long) {
    val am = ctx.getSystemService(AlarmManager::class.java) ?: return
    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + delayMs, intent(ctx))
  }

  fun cancel(ctx: Context) {
    ctx.getSystemService(AlarmManager::class.java)?.cancel(intent(ctx))
  }
}

class LiveAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val pending = goAsync()
    LiveRefresher.refreshAsync(context) { pending.finish() }
  }
}

/** po restarcie telefonu i po aktualizacji aplikacji podgląd wraca sam (budzik nie przetrwa restartu) */
class LiveBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
    if (!LiveStore(context).enabled) return
    val pending = goAsync()
    LiveRefresher.refreshAsync(context) { pending.finish() }
  }
}

/** widżet: od razu z ostatnich danych; gdy są starsze niż 2 min, także odświeżenie z serwera */
class GlucoseWidgetProvider : AppWidgetProvider() {
  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    val store = LiveStore(context)
    val now = System.currentTimeMillis()
    LiveRenderer.renderWidgets(context, store, now)
    if (store.enabled && now - store.fetchedAt > 2 * MIN_MS) {
      val pending = goAsync()
      LiveRefresher.refreshAsync(context) { pending.finish() }
    }
  }
}

/**
 * Push z Firebase: serwer wysyła sam sygnał `t=live` (bez wartości cukru) po każdym nowym odczycie i co 15 min; telefon pobiera skrót z serwera.
 * Test z panelu WWW to `t=live` z `test=1` (starsza aplikacja go nie zna, ale pobiera dane, więc panel i tak widzi, że push dotarł).
 * Alarmy (`t=alarm`, A4) idą do AlarmNotifier: powiadomienie z dźwiękiem budzika, pełny ekran, przyciski i potwierdzenie odbioru.
 * Działa tylko w wersji zbudowanej z google-services.json (inaczej Firebase nie startuje i zostaje zapasowy budzik).
 */
class LiveMessagingService : FirebaseMessagingService() {
  override fun onMessageReceived(message: RemoteMessage) {
    if (message.data["t"] == "alarm") {
      AlarmNotifier.onPush(applicationContext, message.data) // wątek roboczy Firebase: potwierdzenie odbioru idzie stąd, kilka sekund
      return
    }
    if (message.data["t"] != "live") return
    val store = LiveStore(this)
    store.pushAt = System.currentTimeMillis()
    // test z panelu WWW: widoczne powiadomienie z dźwiękiem; pobranie danych niżej potwierdza w panelu, że push dotarł
    if (message.data["test"] == "1") LiveRenderer.testNotification(applicationContext, store)
    if (store.enabled) LiveRefresher.refresh(applicationContext) // wątek roboczy Firebase, kilkanaście sekund na sieć
  }

  override fun onNewToken(token: String) {
    // aplikacja przekaże go serwerowi (PUT /v1/app/device) przy najbliższym uruchomieniu
    LiveStore(this).fcmToken = token
  }
}
