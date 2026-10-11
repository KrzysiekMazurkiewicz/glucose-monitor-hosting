package expo.modules.glucoselive

import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.PackageManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Most JS ↔ podgląd cukru (plan-mobile.md, A9 na Androidzie): włączenie z tokenem podglądu i tekstami w języku aplikacji, wyłączenie, stan,
 * zgoda na pracę bez oszczędzania baterii, widżet na ekranie głównym i token Firebase.
 */
class GlucoseLiveModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("GlucoseLive")

    AsyncFunction("start") { apiUrl: String, token: String, strings: String, locale: String ->
      val store = LiveStore(context)
      store.apiUrl = apiUrl
      store.token = token
      store.stringsJson = strings
      store.locale = locale
      store.etag = null
      store.lastError = null
      store.enabled = true
      LiveRefresher.refreshAsync(context)
    }

    AsyncFunction("updateStrings") { strings: String, locale: String ->
      val store = LiveStore(context)
      store.stringsJson = strings
      store.locale = locale
      // kanały alarmów z nazwami w języku aplikacji (ustawienia systemu pokazują je od razu, jeszcze przed pierwszym alarmem)
      AlarmNotifier.ensureChannels(context, LiveRenderer.strings(store))
      if (store.enabled) LiveRefresher.refreshAsync(context)
    }

    /**
     * Czy ten telefon zadzwoni (A4/A5): powiadomienia, kanały alarmów nie wyłączone przez użytkownika, pełny ekran na blokadzie (Android 14+ – osobna zgoda),
     * kanał alarmów krytycznych przebija „Nie przeszkadzać” (ustawienie kanału), stan „Nie przeszkadzać” teraz.
     */
    Function("alarmStatus") {
      val ctx = context
      val nm = ctx.getSystemService(NotificationManager::class.java)
      val critical = if (Build.VERSION.SDK_INT >= 26) nm?.getNotificationChannel(AlarmChannels.CRITICAL) else null
      val alarm = if (Build.VERSION.SDK_INT >= 26) nm?.getNotificationChannel(AlarmChannels.ALARM) else null
      mapOf(
        "notificationsAllowed" to NotificationManagerCompat.from(ctx).areNotificationsEnabled(),
        "criticalChannelOn" to (critical == null || critical.importance != NotificationManager.IMPORTANCE_NONE),
        "alarmChannelOn" to (alarm == null || alarm.importance != NotificationManager.IMPORTANCE_NONE),
        "fullScreenAllowed" to (if (Build.VERSION.SDK_INT >= 34) nm?.canUseFullScreenIntent() ?: false else true),
        "criticalBypassesDnd" to (critical?.canBypassDnd() ?: false),
        "dndOn" to ((nm?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL) > NotificationManager.INTERRUPTION_FILTER_ALL),
      )
    }

    /** wylogowanie albo odłączenie telefonu (B8): alarmy znikają z ekranu i przestają dzwonić */
    Function("clearAlarms") {
      AlarmNotifier.clearAll(context)
    }

    /** systemowy ekran zgody na pełny ekran alarmu (Android 14+); false = system go nie ma */
    Function("openFullScreenSettings") {
      val ctx = context
      if (Build.VERSION.SDK_INT < 34) return@Function false
      val i = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      runCatching { ctx.startActivity(i) }.isSuccess
    }

    /** ustawienia kanału alarmów krytycznych (dźwięk, „Ignoruj Nie przeszkadzać”); bez kanałów (Android 7) – ustawienia aplikacji */
    Function("openAlarmChannelSettings") {
      val ctx = context
      AlarmNotifier.ensureChannels(ctx, LiveRenderer.strings(LiveStore(ctx)))
      val i = if (Build.VERSION.SDK_INT >= 26) {
        Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName).putExtra(Settings.EXTRA_CHANNEL_ID, AlarmChannels.CRITICAL)
      } else {
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}"))
      }
      runCatching { ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
    }

    AsyncFunction("refresh") {
      LiveRefresher.refreshAsync(context)
    }

    AsyncFunction("stop") {
      val ctx = context
      val store = LiveStore(ctx)
      store.clear()
      LiveScheduler.cancel(ctx)
      LiveRenderer.cancelAll(ctx)
      LiveRenderer.renderWidgets(ctx, store, System.currentTimeMillis())
    }

    Function("status") {
      val ctx = context
      val store = LiveStore(ctx)
      val pm = ctx.getSystemService(PowerManager::class.java)
      val widgets = AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, GlucoseWidgetProvider::class.java)).size
      mapOf(
        "enabled" to store.enabled,
        "lastError" to store.lastError,
        "fetchedAt" to store.fetchedAt.toDouble(),
        "pushAt" to store.pushAt.toDouble(),
        "notificationsAllowed" to NotificationManagerCompat.from(ctx).areNotificationsEnabled(),
        "batteryUnrestricted" to (pm?.isIgnoringBatteryOptimizations(ctx.packageName) ?: false),
        "widgets" to widgets,
        "pushAvailable" to FirebaseApp.getApps(ctx).isNotEmpty(),
      )
    }

    /** systemowe pytanie „Zezwolić na stałe działanie w tle?” (na Samsungu: Bateria › Bez ograniczeń); true = już wyłączone */
    Function("requestBatteryExemption") {
      val ctx = context
      val pm = ctx.getSystemService(PowerManager::class.java)
      if (pm?.isIgnoringBatteryOptimizations(ctx.packageName) == true) return@Function true
      val activity = appContext.currentActivity
      val direct = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${ctx.packageName}"))
      val list = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
      for (i in listOf(direct, list)) {
        try {
          if (activity != null) activity.startActivity(i) else ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
          return@Function false
        } catch (e: Exception) {
          // następna droga
        }
      }
      false
    }

    /** „Wstrzymaj aktywność aplikacji, jeśli nie jest używana”: enabled / disabled / unavailable (LiveModel.unusedRestrictionsName) */
    AsyncFunction("unusedAppRestrictions") { promise: Promise ->
      val ctx = context
      val f = PackageManagerCompat.getUnusedAppRestrictionsStatus(ctx)
      f.addListener({
        val code = runCatching { f.get() }.getOrDefault(0)
        promise.resolve(LiveModel.unusedRestrictionsName(code))
      }, ContextCompat.getMainExecutor(ctx))
    }

    /** systemowy ekran, na którym użytkownik wyłącza wstrzymywanie nieużywanej aplikacji; false = system tego nie ma */
    Function("openUnusedAppSettings") {
      val ctx = context
      try {
        val intent = IntentCompat.createManageUnusedAppRestrictionsIntent(ctx, ctx.packageName)
        val activity = appContext.currentActivity
        if (activity != null) activity.startActivityForResult(intent, 7311) else ctx.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
      } catch (e: Exception) {
        false
      }
    }

    /** ekran aplikacji w ustawieniach systemu (powiadomienia, bateria) */
    Function("openAppSettings") {
      val ctx = context
      val i = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${ctx.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      runCatching { ctx.startActivity(i) }.isSuccess
    }

    /** systemowe okno „Dodać widżet na ekran główny?” (Android 8+, jeśli ekran główny to wspiera) */
    Function("requestPinWidget") {
      val ctx = context
      if (Build.VERSION.SDK_INT < 26) return@Function false
      val mgr = AppWidgetManager.getInstance(ctx)
      if (!mgr.isRequestPinAppWidgetSupported) return@Function false
      mgr.requestPinAppWidget(ComponentName(ctx, GlucoseWidgetProvider::class.java), null, null)
    }

    /** token Firebase tego telefonu albo null (wersja bez google-services.json, brak usług Google) */
    AsyncFunction("getPushToken") { promise: Promise ->
      val ctx = context
      if (FirebaseApp.getApps(ctx).isEmpty()) {
        promise.resolve(null)
        return@AsyncFunction
      }
      FirebaseMessaging.getInstance().token.addOnCompleteListener { t ->
        val token = if (t.isSuccessful) t.result else null
        if (token != null) LiveStore(ctx).fcmToken = token
        promise.resolve(token ?: LiveStore(ctx).fcmToken)
      }
    }
  }
}
