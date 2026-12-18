package app.precisaodotempo

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.Duration
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit

/**
 * Notificações do Nimbus (APK 1.3.0):
 *  - alertas novos do INMET para a cidade aberta no app;
 *  - chuva chegando (Open-Meteo, de 15 em 15 min, próxima hora);
 *  - resumo da manhã no horário escolhido (previsão do INMET);
 *  - umidade baixa e mudança brusca no tempo (Open-Meteo, APK 1.4.0; mesma regra das telas, web/mais.js).
 * A cidade é a mesma do widget (as telas mandam pela ponte JS); as coordenadas vêm de salvarLocal().
 */
object Notificacoes {
    private const val PREFS = "pdt"
    private const val CANAL_ALERTAS = "alertas"
    private const val CANAL_CHUVA = "chuva"
    private const val CANAL_MANHA = "manha"
    private const val CANAL_TEMPO = "mudancas"
    private const val ID_UMIDADE = 2005
    private const val ID_MUDANCA = 2006
    private const val ID_CHUVA = 2001
    private const val ID_MANHA = 2002
    private const val ID_TESTE = 2003
    private const val ID_RESUMO_ALERTAS = 2004
    val FUSO: ZoneId = ZoneId.of("America/Sao_Paulo")

    data class Config(val alertas: Boolean, val chuva: Boolean, val manha: Boolean, val hora: String,
                      val umidade: Boolean, val mudanca: Boolean)

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun config(ctx: Context): Config {
        val p = prefs(ctx)
        return Config(
            p.getBoolean("notif_alertas", true), p.getBoolean("notif_chuva", true),
            p.getBoolean("notif_manha", false), p.getString("notif_hora", "07:00") ?: "07:00",
            p.getBoolean("notif_umidade", true), p.getBoolean("notif_mudanca", true),
        )
    }

    fun salvarConfig(ctx: Context, json: String) {
        val j = runCatching { JSONObject(json) }.getOrNull() ?: return
        val hora = j.optString("hora", "07:00").takeIf { Regex("\\d{2}:\\d{2}").matches(it) } ?: "07:00"
        prefs(ctx).edit()
            .putBoolean("notif_alertas", j.optBoolean("alertas", true))
            .putBoolean("notif_chuva", j.optBoolean("chuva", true))
            .putBoolean("notif_manha", j.optBoolean("manha", false))
            .putString("notif_hora", hora)
            .putBoolean("notif_umidade", j.optBoolean("umidade", true))
            .putBoolean("notif_mudanca", j.optBoolean("mudanca", true))
            .apply()
        agendar(ctx)
    }

    fun salvarLocal(ctx: Context, lat: Double, lon: Double) {
        prefs(ctx).edit().putString("local_lat", lat.toString()).putString("local_lon", lon.toString()).apply()
    }

    fun permitido(ctx: Context): Boolean {
        val permissao = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        return permissao && NotificationManagerCompat.from(ctx).areNotificationsEnabled()
    }

    fun estadoJson(ctx: Context): String {
        val c = config(ctx)
        return JSONObject().put("alertas", c.alertas).put("chuva", c.chuva).put("manha", c.manha)
            .put("hora", c.hora).put("umidade", c.umidade).put("mudanca", c.mudanca)
            .put("permitido", permitido(ctx)).toString()
    }

    fun criarCanais(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CANAL_ALERTAS, "Alertas do INMET", NotificationManager.IMPORTANCE_HIGH)
            .apply { description = "Alertas meteorológicos novos para a sua cidade" })
        nm.createNotificationChannel(NotificationChannel(CANAL_CHUVA, "Chuva chegando", NotificationManager.IMPORTANCE_DEFAULT)
            .apply { description = "Quando a chuva estiver prevista para começar na próxima hora" })
        nm.createNotificationChannel(NotificationChannel(CANAL_MANHA, "Resumo da manhã", NotificationManager.IMPORTANCE_LOW)
            .apply { description = "A previsão do dia no horário escolhido" })
        nm.createNotificationChannel(NotificationChannel(CANAL_TEMPO, "Umidade baixa e mudanças no tempo", NotificationManager.IMPORTANCE_DEFAULT)
            .apply { description = "Umidade abaixo de 30% e mudanças bruscas de temperatura ou de pressão" })
    }

    private fun mostrar(ctx: Context, id: Int, canal: String, titulo: String, texto: String, cor: Int? = null) {
        if (!permitido(ctx)) return
        val abrir = PendingIntent.getActivity(
            ctx, id, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val n = NotificationCompat.Builder(ctx, canal)
            .setSmallIcon(R.drawable.ic_notificacao)
            .setContentTitle(titulo)
            .setContentText(texto)
            .setStyle(NotificationCompat.BigTextStyle().bigText(texto))
            .setContentIntent(abrir)
            .setAutoCancel(true)
            .apply { if (cor != null) setColor(cor) }
            .build()
        try { NotificationManagerCompat.from(ctx).notify(id, n) } catch (_: SecurityException) { /* permissão retirada */ }
    }

    fun teste(ctx: Context) =
        mostrar(ctx, ID_TESTE, CANAL_CHUVA, "Teste do Nimbus", "As notificações estão funcionando.")

    /** Liga ou desliga as verificações em segundo plano conforme a configuração. */
    fun agendar(ctx: Context) {
        val c = config(ctx)
        val wm = WorkManager.getInstance(ctx)
        if (c.alertas || c.chuva || c.umidade || c.mudanca) {
            val pedido = PeriodicWorkRequestBuilder<VerificaTempo>(30, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            wm.enqueueUniquePeriodicWork("verifica-tempo", ExistingPeriodicWorkPolicy.UPDATE, pedido)
        } else wm.cancelUniqueWork("verifica-tempo")
        if (c.manha) agendarManha(ctx, c.hora) else wm.cancelUniqueWork("resumo-manha")
    }

    /** O próprio resumo agenda o do dia seguinte com APPEND_OR_REPLACE, para não cancelar a si mesmo. */
    fun agendarManha(ctx: Context, hora: String, politica: ExistingWorkPolicy = ExistingWorkPolicy.REPLACE) {
        val (h, m) = hora.split(":").map { it.toInt() }
        val agora = ZonedDateTime.now(FUSO)
        var alvo = agora.with(LocalTime.of(h, m))
        if (!alvo.isAfter(agora.plusMinutes(1))) alvo = alvo.plusDays(1)
        val pedido = OneTimeWorkRequestBuilder<ResumoManha>()
            .setInitialDelay(Duration.between(agora, alvo).toMillis(), TimeUnit.MILLISECONDS)
            .build()
        WorkManager.getInstance(ctx).enqueueUniqueWork("resumo-manha", politica, pedido)
    }

    private fun nomeCidade(ctx: Context): String =
        prefs(ctx).getString("widget_cidade", null)?.let { runCatching { JSONObject(it).optString("nome") }.getOrNull() } ?: "sua cidade"

    // ---------- alertas do INMET ----------
    fun verificarAlertas(ctx: Context) {
        if (!WidgetDados.baixarAvisos(ctx)) return
        NimbusWidget.desenharTodos(ctx)
        val lista = runCatching { JSONArray(prefs(ctx).getString("widget_avisos", "[]")) }.getOrNull() ?: return
        val fmt = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
        val agora = LocalDateTime.now(FUSO)
        val ativos = (0 until lista.length()).map { lista.getJSONObject(it) }.filter { a ->
            val fim = runCatching { LocalDateTime.parse(a.optString("fim").take(16), fmt) }.getOrNull()
            fim == null || fim.isAfter(agora)
        }
        val chave = { a: JSONObject -> a.optString("codigo").ifEmpty { a.optString("descricao") + a.optString("inicio") } }
        val vistos = prefs(ctx).getStringSet("notif_vistos", emptySet()) ?: emptySet()
        val novos = ativos.filter { chave(it) !in vistos }
        // Guarda só os que ainda valem, para a lista não crescer para sempre.
        prefs(ctx).edit().putStringSet("notif_vistos", ativos.map(chave).toSet()).apply()
        if (novos.isEmpty() || !config(ctx).alertas) return

        val cidade = nomeCidade(ctx)
        val dm = DateTimeFormatter.ofPattern("dd/MM 'às' HH:mm")
        fun quando(s: String) = runCatching { LocalDateTime.parse(s.take(16), fmt).format(dm) }.getOrDefault(s)
        if (novos.size > 3) {
            mostrar(ctx, ID_RESUMO_ALERTAS, CANAL_ALERTAS, "${novos.size} alertas novos do INMET",
                "Para $cidade: " + novos.joinToString("; ") { "${it.optString("descricao")} (${it.optString("severidade").lowercase()})" })
            return
        }
        for (a in novos) {
            val cor = runCatching { android.graphics.Color.parseColor(a.optString("cor")) }.getOrNull()
            mostrar(ctx, 3000 + (chave(a).hashCode() and 0x0FFF), CANAL_ALERTAS,
                "Alerta do INMET: ${a.optString("descricao")}",
                "${a.optString("severidade")} em $cidade, de ${quando(a.optString("inicio"))} até ${quando(a.optString("fim"))}.",
                cor)
        }
    }

    // ---------- chuva chegando ----------
    private const val MOLHADO = 0.1      // mm em 15 min, a mesma regra das telas (web/extras.js)

    fun verificarChuva(ctx: Context) {
        if (!config(ctx).chuva) return
        val p = prefs(ctx)
        val lat = p.getString("local_lat", null) ?: return
        val lon = p.getString("local_lon", null) ?: return
        val url = "https://api.open-meteo.com/v1/forecast?latitude=$lat&longitude=$lon" +
            "&minutely_15=precipitation&forecast_minutely_15=5&timezone=America%2FSao_Paulo"
        val j = baixar(url) ?: return
        val m = j.optJSONObject("minutely_15") ?: return
        val horas = m.optJSONArray("time") ?: return
        val mm = m.optJSONArray("precipitation") ?: return
        val agora = System.currentTimeMillis()
        if (mm.optDouble(0, 0.0) >= MOLHADO) {          // já está chovendo: não avisa "chegando"
            p.edit().putLong("notif_chuva_em", agora).apply(); return
        }
        val ini = (1 until mm.length()).firstOrNull { mm.optDouble(it, 0.0) >= MOLHADO } ?: return
        if (agora - p.getLong("notif_chuva_em", 0) < 3 * 3600_000L) return   // no máximo um aviso a cada 3 h
        val pico = (ini until mm.length()).maxOf { mm.optDouble(it, 0.0) } * 4
        val forca = if (pico < 2.5) "fraca" else if (pico < 10) "moderada" else "forte"
        val hora = horas.optString(ini).takeLast(5)
        val minutos = runCatching {
            Duration.between(LocalTime.now(FUSO), LocalTime.parse(hora)).toMinutes().let { if (it < 0) it + 1440 else it }
        }.getOrDefault(-1)
        val em = if (minutos in 0..15) "nos próximos minutos" else if (minutos > 0) "em cerca de ${(minutos / 5) * 5} min" else ""
        mostrar(ctx, ID_CHUVA, CANAL_CHUVA, "Chuva chegando em ${nomeCidade(ctx)}",
            "Chuva $forca deve começar por volta das $hora${if (em.isNotEmpty()) " ($em)" else ""}.")
        p.edit().putLong("notif_chuva_em", agora).apply()
    }

    // ---------- umidade baixa e mudança brusca (uma consulta, no máximo um aviso de cada por dia) ----------
    fun verificarDia(ctx: Context) {
        val c = config(ctx)
        if (!c.umidade && !c.mudanca) return
        val p = prefs(ctx)
        val agora = ZonedDateTime.now(FUSO)
        if (agora.hour < 7 || agora.hour >= 21) return                 // não acorda ninguém
        val lat = p.getString("local_lat", null) ?: return
        val lon = p.getString("local_lon", null) ?: return
        val j = baixar("https://api.open-meteo.com/v1/forecast?latitude=$lat&longitude=$lon" +
            "&daily=temperature_2m_max,temperature_2m_min,relative_humidity_2m_min&hourly=pressure_msl" +
            "&past_days=1&forecast_days=3&timezone=America%2FSao_Paulo") ?: return
        val d = j.optJSONObject("daily") ?: return
        val mx = d.optJSONArray("temperature_2m_max") ?: return
        val mn = d.optJSONArray("temperature_2m_min") ?: return
        val ur = d.optJSONArray("relative_humidity_2m_min")
        val hoje = agora.toLocalDate().toString()
        val cidade = nomeCidade(ctx)
        fun r(a: JSONArray, i: Int) = Math.round(a.optDouble(i, Double.NaN)).toInt()

        // índices: 0 = ontem, 1 = hoje, 2 = amanhã, 3 = depois de amanhã
        if (c.umidade && p.getString("notif_umidade_dia", "") != hoje && ur != null && !ur.isNull(1)) {
            val u = ur.optInt(1)
            val nivel = when { u <= 11 -> "emergência"; u <= 20 -> "alerta"; u <= 30 -> "atenção"; else -> null }
            if (nivel != null) {
                mostrar(ctx, ID_UMIDADE, CANAL_TEMPO, "Umidade baixa hoje em $cidade ($nivel)",
                    "A umidade deve chegar a $u% à tarde. Beba bastante água e evite exercícios ao ar livre entre 10h e 16h.",
                    0xFFFFBF69.toInt())
                p.edit().putString("notif_umidade_dia", hoje).apply()
            }
        }
        if (c.mudanca && p.getString("notif_mudanca_dia", "") != hoje) {
            val nomes = listOf("", "hoje", "amanhã", "depois de amanhã")
            var titulo: String? = null; var texto = ""
            for (k in listOf(2, 3)) {
                if (mx.isNull(1) || mx.isNull(k)) continue
                val dMax = mx.optDouble(k) - mx.optDouble(1)
                val dMin = mn.optDouble(k) - mn.optDouble(1)
                if (dMax <= -8 || dMin <= -8) {
                    titulo = "Frio chegando ${nomes[k]} em $cidade"
                    texto = "A máxima cai de ${r(mx, 1)}° para ${r(mx, k)}° e a mínima vai a ${r(mn, k)}°. Separe um agasalho."
                    break
                }
                if (dMax >= 8) {
                    titulo = "Calor forte ${nomes[k]} em $cidade"
                    texto = "A máxima sobe de ${r(mx, 1)}° para ${r(mx, k)}°. Beba água e evite o sol do meio-dia."
                    break
                }
            }
            if (titulo == null) {
                // pressão caindo mais de 5 hPa em 12 h
                val h = j.optJSONObject("hourly")
                val horas = h?.optJSONArray("time"); val pr = h?.optJSONArray("pressure_msl")
                val chaveHora = agora.format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH")) + ":00"
                val i = if (horas == null) -1 else (0 until horas.length()).firstOrNull { horas.optString(it) == chaveHora } ?: -1
                if (pr != null && i >= 12 && !pr.isNull(i) && !pr.isNull(i - 12) && pr.optDouble(i) - pr.optDouble(i - 12) <= -5) {
                    titulo = "O tempo deve virar em $cidade"
                    texto = "A pressão caiu ${"%.1f".format(pr.optDouble(i - 12) - pr.optDouble(i)).replace('.', ',')} hPa em 12 horas: sinal de frente fria ou temporal nas próximas horas."
                }
            }
            if (titulo != null) {
                mostrar(ctx, ID_MUDANCA, CANAL_TEMPO, titulo, texto, 0xFF4D9FEF.toInt())
                p.edit().putString("notif_mudanca_dia", hoje).apply()
            }
        }
    }

    // ---------- resumo da manhã ----------
    fun resumoManha(ctx: Context) {
        runCatching { WidgetDados.baixar(ctx) }                        // sem rede: usa a última previsão salva
        runCatching { WidgetDados.baixarAvisos(ctx) }
        val prev = prefs(ctx).getString("widget_previsao", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        val hojeBR = java.time.LocalDate.now(FUSO).format(DateTimeFormatter.ofPattern("dd/MM/yyyy"))
        val hoje = prev.optJSONObject(hojeBR) ?: return               // previsão velha demais: não manda nada errado
        val partes = listOf("manha" to "Manhã", "tarde" to "Tarde", "noite" to "Noite")
            .mapNotNull { (k, nome) -> hoje.optJSONObject(k)?.let { nome to it } }
            .ifEmpty { listOf("Hoje" to hoje) }
        val max = partes.maxOf { it.second.optInt("temp_max") }
        val min = partes.minOf { it.second.optInt("temp_min") }
        val linhas = partes.joinToString("\n") { (nome, o) -> "$nome: ${o.optString("resumo")}" }
        val chuva = partes.any { Regex("chuv|pancada|trovoada|garoa").containsMatchIn(it.second.optString("resumo").lowercase()) }
        val alerta = WidgetDados.proximoAlertaTexto(prefs(ctx).getString("widget_avisos", null))
        val texto = linhas + (if (chuva) "\nLeve o guarda-chuva." else "") + (alerta?.let { "\nAlerta: $it" } ?: "")
        mostrar(ctx, ID_MANHA, CANAL_MANHA, "Hoje em ${nomeCidade(ctx)}: $min° a $max°", texto)
    }

    private fun baixar(url: String): JSONObject? {
        val con = URL(url).openConnection() as HttpURLConnection
        con.connectTimeout = 10_000; con.readTimeout = 15_000
        con.setRequestProperty("User-Agent", "Nimbus/${BuildConfig.VERSION_NAME} (Android; notificações)")
        return try {
            if (con.responseCode != 200) null else JSONObject(con.inputStream.bufferedReader().use { it.readText() })
        } catch (_: Exception) { null } finally { con.disconnect() }
    }
}

/** A cada 30 min (com internet): alertas novos e chuva chegando. */
class VerificaTempo(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        runCatching { Notificacoes.verificarAlertas(applicationContext) }
        runCatching { Notificacoes.verificarChuva(applicationContext) }
        runCatching { Notificacoes.verificarDia(applicationContext) }
        return Result.success()
    }
}

/** Uma vez por dia, no horário escolhido; agenda a do dia seguinte ao terminar. */
class ResumoManha(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        runCatching { Notificacoes.resumoManha(applicationContext) }
        val c = Notificacoes.config(applicationContext)
        if (c.manha) Notificacoes.agendarManha(applicationContext, c.hora, ExistingWorkPolicy.APPEND_OR_REPLACE)
        return Result.success()
    }
}
