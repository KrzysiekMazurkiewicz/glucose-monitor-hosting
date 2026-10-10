package expo.modules.glucoselive

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** wynik jednego pytania GET /v1/app/live */
sealed class LiveFetch {
  data class Ok(val body: String, val etag: String?) : LiveFetch()
  object NotModified : LiveFetch()
  /** 401: token podglądu zastąpiony, wyłączony albo telefon bez żywej sesji – podgląd się zatrzymuje */
  data class SignedOut(val code: String?) : LiveFetch()
  data class Failed(val reason: String) : LiveFetch()
}

/** jedno krótkie zapytanie HTTPS (10 s), bez bibliotek; wołane z wątku tła */
object LiveApi {
  /** POST JSON (alarmy: „Zajmuję się” / „Drzemka”, potwierdzenie odbioru); kod HTTP i treść odpowiedzi albo kod 0 przy braku sieci */
  fun postJson(url: String, body: String, userAgent: String): Pair<Int, String?> {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(url).openConnection() as HttpURLConnection).apply {
        connectTimeout = 10_000
        readTimeout = 10_000
        requestMethod = "POST"
        doOutput = true
        setRequestProperty("Content-Type", "application/json")
        setRequestProperty("Accept", "application/json")
        setRequestProperty("User-Agent", userAgent)
        setRequestProperty("X-App-Platform", "android")
        useCaches = false
      }
      conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
      val code = conn.responseCode
      val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() }
      code to text
    } catch (e: Exception) {
      0 to null
    } finally {
      conn?.disconnect()
    }
  }

  fun fetch(apiUrl: String, token: String, etag: String?, userAgent: String, phoneState: String? = null): LiveFetch {
    var conn: HttpURLConnection? = null
    return try {
      conn = (URL(apiUrl.trimEnd('/') + "/v1/app/live").openConnection() as HttpURLConnection).apply {
        connectTimeout = 10_000
        readTimeout = 10_000
        requestMethod = "GET"
        setRequestProperty("Authorization", "Bearer $token")
        setRequestProperty("Accept", "application/json")
        setRequestProperty("User-Agent", userAgent)
        setRequestProperty("X-App-Platform", "android")
        if (etag != null) setRequestProperty("If-None-Match", etag)
        if (phoneState != null) setRequestProperty("X-GH-Phone", phoneState)
        useCaches = false
      }
      when (val code = conn.responseCode) {
        200 -> LiveFetch.Ok(conn.inputStream.bufferedReader().use { it.readText() }, conn.getHeaderField("ETag"))
        304 -> LiveFetch.NotModified
        401 -> {
          val body = conn.errorStream?.bufferedReader()?.use { it.readText() }
          LiveFetch.SignedOut(body?.let { runCatching { JSONObject(it).optString("code") }.getOrNull() })
        }
        else -> LiveFetch.Failed("http_$code")
      }
    } catch (e: Exception) {
      LiveFetch.Failed(e.javaClass.simpleName)
    } finally {
      conn?.disconnect()
    }
  }
}
