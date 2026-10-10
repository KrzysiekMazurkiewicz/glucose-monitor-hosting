package expo.modules.glucoselive

import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * Pełny ekran alarmu (A4, E07): otwiera się sam na zablokowanym telefonie (powiadomienie z pełnym ekranem) albo po dotknięciu alarmu. Osoba, reguła i wartość
 * z treści alarmu; „Zajmuję się” / „Drzemka” zapisują się na serwerze bez odblokowania telefonu, „Wycisz” kończy dzwonienie, a alarm zostaje.
 * Bez React Native: działa także przy zamkniętej aplikacji. Notka „X zajmuje się” albo koniec alarmu zamykają ekran (closeIfShowing).
 */
class AlarmActivity : Activity() {
  companion object {
    @Volatile private var current: AlarmActivity? = null

    /** inny kanał zakończył ten epizod (ktoś się zajmuje, alarm minął, kliknięcie w powiadomieniu): ekran nie wisi dalej */
    fun closeIfShowing(key: String) {
      val a = current ?: return
      if (a.alarm?.key == key) a.runOnUiThread { a.finish() }
    }
  }

  private var alarm: AlarmMessage? = null
  private lateinit var status: TextView
  private val buttons = mutableListOf<Button>()
  private val ui = Handler(Looper.getMainLooper())

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (Build.VERSION.SDK_INT >= 27) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    render(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    render(intent)
  }

  override fun onResume() {
    super.onResume()
    current = this
  }

  override fun onPause() {
    super.onPause()
    if (current === this) current = null
  }

  private fun dp(v: Int): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

  private fun render(intent: Intent) {
    val m = AlarmMessage.fromJson(intent.getStringExtra(AlarmNotifier.EXTRA_ALARM))
    if (m == null) {
      finish()
      return
    }
    alarm = m
    val s = LiveRenderer.strings(LiveStore(this))
    buttons.clear()
    val red = Color.parseColor("#9B1C1C")
    window.statusBarColor = red
    val col = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      // u góry miejsce na wysunięte powiadomienie alarmu (system pokazuje je nad ekranem, dopóki alarm dzwoni)
      setPadding(dp(24), dp(132), dp(24), dp(24))
    }
    fun text(t: String, sizeSp: Float, bold: Boolean, top: Int = 0) = TextView(this).apply {
      text = t
      setTextColor(Color.WHITE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
      if (bold) typeface = Typeface.DEFAULT_BOLD
      setPadding(0, dp(top), 0, 0)
    }
    col.addView(text(if (m.kind == "test") s.alarmTestLabel else s.alarmLabel, 14f, true).apply { letterSpacing = 0.12f })
    col.addView(text(m.title, 30f, true, 24))
    if (m.body.isNotEmpty()) col.addView(text(m.body, 18f, false, 12))
    status = text("", 16f, true, 16)
    col.addView(status)

    fun button(label: String, primary: Boolean, onTap: () -> Unit) = Button(this).apply {
      text = label
      isAllCaps = false
      setTextSize(TypedValue.COMPLEX_UNIT_SP, if (primary) 22f else 17f)
      typeface = Typeface.DEFAULT_BOLD
      setTextColor(if (primary) red else Color.WHITE)
      background = GradientDrawable().apply {
        cornerRadius = dp(18).toFloat()
        if (primary) setColor(Color.WHITE) else {
          setColor(Color.TRANSPARENT)
          setStroke(dp(2), Color.WHITE)
        }
      }
      minHeight = dp(if (primary) 72 else 56)
      layoutParams = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(12) }
      setOnClickListener { onTap() }
      buttons.add(this)
    }
    val actions = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(0, dp(24), 0, 0) }
    if (m.hasButtons) {
      actions.addView(button(m.ack, true) { act("ack") })
      if (m.snooze.isNotEmpty()) actions.addView(button(m.snooze, false) { act("snooze") })
      // „Wycisz ten alarm” (do końca epizodu, cała rodzina) – nie przy bardzo niskim cukrze i braku danych (serwer nie daje etykiety)
      if (m.canMute) {
        actions.addView(button(m.mute, false) { act("mute") })
        actions.addView(text(s.alarmMuteHint, 13f, false, 4))
      }
    }
    if (m.ringing) actions.addView(button(s.alarmSilence, false) { silence() })
    actions.addView(button(s.alarmOpenApp, false) { openApp() })
    if (!m.hasButtons) actions.addView(button(s.alarmClose, false) { finish() })
    col.addView(actions)

    val root = ScrollView(this).apply {
      setBackgroundColor(red)
      isFillViewport = true
      addView(col)
    }
    setContentView(root)
  }

  private fun busy(on: Boolean) {
    for (b in buttons) b.isEnabled = !on
  }

  private fun act(action: String) {
    val m = alarm ?: return
    val s = LiveRenderer.strings(LiveStore(this))
    busy(true)
    status.text = s.alarmSending
    AlarmNotifier.performAsync(this, m, action) { message ->
      ui.post {
        if (isFinishing) return@post
        if (message == null) {
          status.text = s.alarmFailed
          busy(false)
        } else {
          status.text = "✓ $message"
          ui.postDelayed({ finish() }, 1500)
        }
      }
    }
  }

  private fun silence() {
    val m = alarm ?: return
    AlarmNotifier.performAsync(this, m, "silence") {}
    status.text = ""
    buttons.firstOrNull { it.text == LiveRenderer.strings(LiveStore(this)).alarmSilence }?.visibility = View.GONE
  }

  private fun openApp() {
    val launch = packageManager.getLaunchIntentForPackage(packageName)?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK) ?: return
    val km = getSystemService(KeyguardManager::class.java)
    if (Build.VERSION.SDK_INT >= 26 && km != null && km.isKeyguardLocked) {
      km.requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
        override fun onDismissSucceeded() {
          startActivity(launch)
          finish()
        }
      })
    } else {
      startActivity(launch)
      finish()
    }
  }
}
