package expo.modules.glucoselive

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Typeface
import android.os.Build
import android.view.View
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Stałe powiadomienie z cukrem (blokada, pasek stanu: liczba jako ikona) i widżet ekranu głównego, z ostatniej odpowiedzi serwera.
 * Wiek świeżego odczytu w powiadomieniu liczy sam system (`setWhen`), więc nie trzeba budzić telefonu co minutę; w widżecie stoi godzina odczytu.
 */
object LiveRenderer {
  const val CHANNEL_ID = "glucose_live_v1"
  private const val NOTIFICATION_ID = 4711
  private const val SIGNED_OUT_ID = 4712
  private const val TEST_ID = 4713
  const val TEST_CHANNEL_ID = "gh_test_v1"

  // kolory poziomów: powiadomienie (akcent, tło jasne) i widżet (tekst na ciemnym tle)
  private const val TEAL = 0xFF0E6B5E.toInt()
  private fun accent(level: Level?, stale: Boolean): Int = when {
    stale || level == null -> 0xFF5F6D70.toInt()
    level == Level.VERY_LOW || level == Level.LOW -> 0xFFB42A2A.toInt()
    level == Level.HIGH || level == Level.VERY_HIGH -> 0xFF9A5B10.toInt()
    else -> TEAL
  }
  private fun onDark(level: Level?, stale: Boolean): Int = when {
    stale || level == null -> 0xFF9AA5A8.toInt()
    level == Level.VERY_LOW -> 0xFFFF6B6B.toInt()
    level == Level.LOW -> 0xFFFF9A9A.toInt()
    level == Level.HIGH -> 0xFFF5C26B.toInt()
    level == Level.VERY_HIGH -> 0xFFF59E0B.toInt()
    else -> Color.WHITE
  }

  fun strings(store: LiveStore): LiveStrings =
    LiveStrings.fromJson(store.stringsJson?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject())

  fun locale(store: LiveStore): Locale = store.locale?.let { Locale.forLanguageTag(it) } ?: Locale.getDefault()

  private fun snapshot(store: LiveStore): LiveSnapshot? = store.lastJson?.let { runCatching { LiveModel.parse(it) }.getOrNull() }

  private fun launchIntent(ctx: Context): PendingIntent? {
    val i = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName) ?: return null
    i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(ctx, 0, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  /** kanał bez dźwięku i wibracji, widoczny na blokadzie; ponowne utworzenie odświeża nazwę w języku aplikacji */
  private fun ensureChannel(ctx: Context, s: LiveStrings) {
    if (Build.VERSION.SDK_INT < 26) return
    val ch = NotificationChannel(CHANNEL_ID, s.channelName, NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = s.channelDescription
      setSound(null, null)
      enableVibration(false)
      enableLights(false)
      setShowBadge(false)
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
    }
    ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
  }

  /** powiadomienie i widżety według stanu podglądu */
  fun render(ctx: Context, store: LiveStore, now: Long) {
    if (!store.enabled) {
      NotificationManagerCompat.from(ctx).cancel(NOTIFICATION_ID)
      renderWidgets(ctx, store, now)
      return
    }
    val s = strings(store)
    ensureChannel(ctx, s)
    NotificationManagerCompat.from(ctx).cancel(SIGNED_OUT_ID)
    post(ctx, NOTIFICATION_ID, notification(ctx, snapshot(store), store.lastError, s, locale(store), now))
    renderWidgets(ctx, store, now)
  }

  /** serwer odrzucił token: zamiast cukru zwykłe (do zamknięcia) powiadomienie „otwórz aplikację”, widżet bez danych */
  fun signedOut(ctx: Context, store: LiveStore) {
    val s = strings(store)
    ensureChannel(ctx, s)
    val nm = NotificationManagerCompat.from(ctx)
    nm.cancel(NOTIFICATION_ID)
    val n = NotificationCompat.Builder(ctx, CHANNEL_ID)
      .setSmallIcon(IconCompat.createWithBitmap(valueIcon("!", false)))
      .setContentTitle(s.signedOut)
      .setContentIntent(launchIntent(ctx))
      .setAutoCancel(true)
      .setSilent(true)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .build()
    post(ctx, SIGNED_OUT_ID, n)
    renderWidgets(ctx, store, System.currentTimeMillis())
  }

  /** powiadomienie testowe z panelu WWW: osobny kanał z dźwiękiem (wyskakuje na ekranie), znika po dotknięciu */
  fun testNotification(ctx: Context, store: LiveStore) {
    val s = strings(store)
    if (Build.VERSION.SDK_INT >= 26) {
      val ch = NotificationChannel(TEST_CHANNEL_ID, s.testChannelName, NotificationManager.IMPORTANCE_HIGH).apply {
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      }
      ctx.getSystemService(NotificationManager::class.java).createNotificationChannel(ch)
    }
    val n = NotificationCompat.Builder(ctx, TEST_CHANNEL_ID)
      .setSmallIcon(IconCompat.createWithBitmap(valueIcon("✓", false)))
      .setColor(TEAL)
      .setContentTitle(s.testTitle)
      .setContentText(s.testText)
      .setStyle(NotificationCompat.BigTextStyle().bigText(s.testText))
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(launchIntent(ctx))
      .build()
    post(ctx, TEST_ID, n)
  }

  fun cancelAll(ctx: Context) {
    val nm = NotificationManagerCompat.from(ctx)
    nm.cancel(NOTIFICATION_ID)
    nm.cancel(SIGNED_OUT_ID)
  }

  @Suppress("MissingPermission")
  private fun post(ctx: Context, id: Int, n: Notification) {
    // bez zgody na powiadomienia (Android 13+) system i tak nic nie pokaże; widżet działa dalej
    if (!NotificationManagerCompat.from(ctx).areNotificationsEnabled()) return
    try {
      NotificationManagerCompat.from(ctx).notify(id, n)
    } catch (e: SecurityException) {
      // zgoda cofnięta w trakcie
    }
  }

  private fun notification(ctx: Context, snap: LiveSnapshot?, error: String?, s: LiveStrings, locale: Locale, now: Long): Notification {
    val b = NotificationCompat.Builder(ctx, CHANNEL_ID)
      .setGroup("gh_live")
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_STATUS)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setContentIntent(launchIntent(ctx))
    val first = snap?.persons?.firstOrNull()
    if (first == null) {
      return b.setSmallIcon(IconCompat.createWithBitmap(valueIcon("–", true)))
        .setContentTitle(if (error == "offline") s.offline else if (snap == null) s.loading else s.noReadings)
        .setShowWhen(false)
        .build()
    }
    val stale = LiveModel.isStale(first.at, now)
    val level = first.value?.let { LiveModel.level(it) }
    val iconText = first.value?.let { LiveModel.formatValue(it, first.mmol, locale) } ?: "–"
    b.setSmallIcon(IconCompat.createWithBitmap(valueIcon(iconText, stale)))
      .setColor(accent(level, stale))
      .setContentTitle(LiveModel.titleLine(first, now, locale, s))
    if (first.at != null && !stale) b.setWhen(first.at).setShowWhen(true) else b.setShowWhen(false)

    // pod tytułem: alarm pierwszej osoby, pozostałe osoby z ich alarmami, brak połączenia; po rozwinięciu każda rzecz w osobnej linii
    val extra = listOfNotNull(LiveModel.alarmLine(first, s)) +
      snap.persons.drop(1).flatMap { p -> listOfNotNull(LiveModel.titleLine(p, now, locale, s), LiveModel.alarmLine(p, s)) } +
      listOfNotNull(if (error == "offline") s.offline else null)
    if (extra.isNotEmpty()) b.setContentText(extra.joinToString(" · "))
    if (extra.size > 1) b.setStyle(NotificationCompat.BigTextStyle().bigText(extra.joinToString("\n")))
    return b.build()
  }

  /** liczba cukru jako ikona paska stanu: system bierze tylko kanał alfa, więc biały tekst na przezroczystym tle; nieaktualny odczyt półprzezroczysty */
  fun valueIcon(text: String, dim: Boolean): Bitmap {
    val size = 96
    val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val p = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      alpha = if (dim) 130 else 255
      typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
      textAlign = Paint.Align.CENTER
    }
    var ts = size * 0.86f
    p.textSize = ts
    while (p.measureText(text) > size * 1.0f && ts > 12f) {
      ts -= 2f
      p.textSize = ts
    }
    Canvas(bmp).drawText(text, size / 2f, size / 2f - (p.descent() + p.ascent()) / 2f, p)
    return bmp
  }

  /** mini-wykres 3 h: pasmo 70–180, linia, kropka ostatniego odczytu w kolorze poziomu */
  fun sparkline(p: LivePerson, now: Long, width: Int = 360, height: Int = 96): Bitmap {
    val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    val lo = 40.0
    val hi = 300.0
    val pad = 6f
    fun y(v: Double) = (pad + (height - 2 * pad) * (1 - ((v.coerceIn(lo, hi) - lo) / (hi - lo)))).toFloat()
    val from = now - 3 * 3_600_000L
    fun x(t: Long) = (pad + (width - 2 * pad) * ((t - from).toDouble() / (now - from)).coerceIn(0.0, 1.0)).toFloat()
    c.drawRect(pad, y(180.0), width - pad, y(70.0), Paint().apply { color = 0x2E4FD1C5 })
    val pts = p.spark.filter { it.first >= from }
    val stale = LiveModel.isStale(p.at, now)
    if (pts.size >= 2) {
      val path = Path()
      pts.forEachIndexed { i, (t, v) -> if (i == 0) path.moveTo(x(t), y(v)) else path.lineTo(x(t), y(v)) }
      c.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = 5f
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
        color = if (stale) 0xFF9AA5A8.toInt() else 0xFF4FD1C5.toInt()
      })
    }
    pts.lastOrNull()?.let { (t, v) ->
      c.drawCircle(x(t), y(v), 8f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = onDark(LiveModel.level(v), stale) })
    }
    return bmp
  }

  /** wszystkie widżety GlucareHub na ekranie głównym */
  fun renderWidgets(ctx: Context, store: LiveStore, now: Long) {
    val mgr = AppWidgetManager.getInstance(ctx)
    val ids = mgr.getAppWidgetIds(ComponentName(ctx, GlucoseWidgetProvider::class.java))
    if (ids.isEmpty()) return
    mgr.updateAppWidget(ids, widgetViews(ctx, store, now))
  }

  private fun widgetViews(ctx: Context, store: LiveStore, now: Long): RemoteViews {
    val root = RemoteViews(ctx.packageName, R.layout.glucose_widget)
    root.removeAllViews(R.id.gl_rows)
    launchIntent(ctx)?.let { root.setOnClickPendingIntent(R.id.gl_root, it) }
    val s = strings(store)
    val snap = if (store.enabled) snapshot(store) else null
    val message = when {
      store.lastError == "signed_out" -> s.signedOut
      !store.enabled -> ctx.getString(R.string.glucose_live_widget_off)
      snap == null -> if (store.lastError == "offline") s.offline else s.loading
      snap.persons.isEmpty() -> s.noReadings
      else -> null
    }
    if (message != null) {
      root.setTextViewText(R.id.gl_message, message)
      root.setViewVisibility(R.id.gl_message, View.VISIBLE)
      return root
    }
    root.setViewVisibility(R.id.gl_message, if (store.lastError == "offline") View.VISIBLE else View.GONE)
    if (store.lastError == "offline") root.setTextViewText(R.id.gl_message, s.offline)
    val locale = locale(store)
    val hhmm = SimpleDateFormat("HH:mm", locale)
    for (p in snap!!.persons.take(3)) {
      val row = RemoteViews(ctx.packageName, R.layout.glucose_widget_row)
      val stale = LiveModel.isStale(p.at, now)
      val level = p.value?.let { LiveModel.level(it) }
      row.setTextViewText(R.id.gl_name, p.name)
      row.setTextViewText(R.id.gl_time, p.at?.let { if (stale) s.noNewData.replace("{n}", LiveModel.minutesSince(it, now).toString()) else hhmm.format(Date(it)) } ?: s.noReadings)
      row.setTextViewText(R.id.gl_value, p.value?.let { LiveModel.formatValue(it, p.mmol, locale) } ?: "–")
      row.setTextColor(R.id.gl_value, onDark(level, stale))
      val detail = listOfNotNull(
        LiveModel.arrow(p.direction, p.delta5).ifEmpty { null },
        p.delta5?.let { LiveModel.formatDelta(it, p.mmol, locale) },
        LiveModel.unitLabel(p.mmol),
      ).joinToString(" ")
      row.setTextViewText(R.id.gl_detail, detail)
      val alarm = LiveModel.alarmLine(p, s)
      row.setViewVisibility(R.id.gl_alarm, if (alarm != null) View.VISIBLE else View.GONE)
      if (alarm != null) row.setTextViewText(R.id.gl_alarm, alarm)
      row.setImageViewBitmap(R.id.gl_spark, sparkline(p, now))
      root.addView(R.id.gl_rows, row)
    }
    return root
  }
}
