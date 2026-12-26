package app.precisaodotempo

import android.content.Context
import androidx.annotation.DrawableRes
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale
import kotlin.math.roundToInt

/**
 * Dados do widget e do resumo da manhã: previsão do Open-Meteo (a mesma das telas, APK 1.5.0) e avisos do INMET.
 * As telas mandam só a cidade e as coordenadas (ponte JS); a previsão é baixada aqui e guardada em SharedPreferences.
 */
object WidgetDados {
    private const val PREFS = "pdt"
    private const val CIDADE = "widget_cidade"      // {"id", "nome", "uf", "lat", "lon"}
    private const val PREVISAO = "widget_om"        // {"id": código IBGE, "om": resposta do Open-Meteo}
    private const val QUANDO = "widget_quando"
    private const val AVISOS = "widget_avisos"     // [{"descricao","severidade","nivel","cor","inicio","fim"}] já filtrados para a cidade
    private val FUSO: ZoneId = ZoneId.of("America/Sao_Paulo")

    data class Periodo(val nome: String, val max: Int, val min: Int, val codigo: Int, val resumo: String)
    data class Dia(val abrev: String, val max: Int, val min: Int, @DrawableRes val icone: Int)
    data class Alerta(val texto: String, val cor: Int)
    data class Tela(
        val cidade: String, val uf: String, val temp: Int, val max: Int, val min: Int,
        val resumo: String, @DrawableRes val icone: Int, val cena: String, val dias: List<Dia>, val atualizado: Long,
        val alerta: Alerta?,
    )

    /** Cidade aberta nas telas, com as coordenadas. */
    fun salvarCidade(ctx: Context, cidadeJson: String, lat: Double, lon: Double) {
        val o = JSONObject(cidadeJson).put("lat", lat).put("lon", lon)
        prefs(ctx).edit().putString(CIDADE, o.toString()).apply()
    }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private fun cidade(ctx: Context) = prefs(ctx).getString(CIDADE, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun nomeDaCidade(ctx: Context): String? = cidade(ctx)?.optString("nome")

    fun marcarAtualizando(ctx: Context, sim: Boolean) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("widget_atualizando", sim).apply()
    }
    fun atualizando(ctx: Context) = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("widget_atualizando", false)

    fun salvarAvisos(ctx: Context, avisosJson: String) {
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(AVISOS, avisosJson).apply()
    }

    fun cidadeId(ctx: Context): String? =
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(CIDADE, null)
            ?.let { runCatching { JSONObject(it).get("id").toString() }.getOrNull() }

    /** Baixa a previsão do Open-Meteo para a cidade salva. Roda fora da thread principal. */
    fun baixar(ctx: Context): Boolean {
        val c = cidade(ctx) ?: return false
        val id = c.get("id").toString()
        // Cidade salva por um APK anterior a 1.5.0 não tem coordenadas: usa as do aviso de chuva (mesma cidade).
        val lat = if (c.has("lat")) c.getDouble("lat").toString() else prefs(ctx).getString("local_lat", null) ?: return false
        val lon = if (c.has("lon")) c.getDouble("lon").toString() else prefs(ctx).getString("local_lon", null) ?: return false
        val con = URL("https://api.open-meteo.com/v1/forecast?latitude=$lat&longitude=$lon" +
            "&current=temperature_2m,weather_code,is_day&hourly=temperature_2m,weather_code,is_day" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset" +
            "&timezone=America%2FSao_Paulo&forecast_days=6").openConnection() as HttpURLConnection
        con.connectTimeout = 10_000; con.readTimeout = 15_000
        con.setRequestProperty("User-Agent", "Nimbus/${BuildConfig.VERSION_NAME} (Android; widget)")
        return try {
            if (con.responseCode != 200) return false
            val om = JSONObject(con.inputStream.bufferedReader().use { it.readText() })
            if (om.optJSONObject("daily") == null || om.optJSONObject("hourly") == null) return false
            if (cidadeId(ctx) != id) return false                       // trocou de cidade enquanto baixava
            prefs(ctx).edit().putString(PREVISAO, JSONObject().put("id", id).put("om", om).toString())
                .putLong(QUANDO, System.currentTimeMillis()).remove("widget_previsao").apply()
            true
        } finally { con.disconnect() }
    }

    /** Baixa os avisos ativos do INMET e guarda só os que atingem a cidade salva. */
    fun baixarAvisos(ctx: Context): Boolean {
        val id = cidadeId(ctx) ?: return false
        val con = URL("https://apiprevmet3.inmet.gov.br/avisos/ativos").openConnection() as HttpURLConnection
        con.connectTimeout = 10_000; con.readTimeout = 20_000
        con.setRequestProperty("User-Agent", "Nimbus/${BuildConfig.VERSION_NAME} (Android; widget)")
        return try {
            if (con.responseCode != 200) return false
            val j = JSONObject(con.inputStream.bufferedReader().use { it.readText() })
            val saida = JSONArray()
            val vistos = HashSet<String>()
            for (grupo in listOf("hoje", "futuro")) {
                val lista = j.optJSONArray(grupo) ?: continue
                for (i in 0 until lista.length()) {
                    val a = lista.getJSONObject(i)
                    if (!vistos.add(a.optString("codigo"))) continue
                    if (a.optString("geocodes").split(",").none { it.trim() == id }) continue
                    saida.put(JSONObject().put("codigo", a.optString("codigo"))
                        .put("descricao", a.optString("descricao")).put("severidade", a.optString("severidade"))
                        .put("nivel", a.optString("id_severidade")).put("cor", a.optString("aviso_cor"))
                        .put("inicio", a.optString("inicio")).put("fim", a.optString("fim")))
                }
            }
            salvarAvisos(ctx, saida.toString())
            true
        } finally { con.disconnect() }
    }

    /**
     * O próximo alerta importante, um só: entre os que não terminaram, se algum já está valendo,
     * o mais grave deles; senão, o que começa primeiro.
     */
    fun proximoAlertaTexto(json: String?): String? = proximoAlerta(json)?.texto

    private fun proximoAlerta(json: String?): Alerta? {
        val lista = runCatching { JSONArray(json ?: return null) }.getOrNull() ?: return null
        val agora = LocalDateTime.now(FUSO)
        val fmt = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
        data class A(val o: JSONObject, val ini: LocalDateTime, val fim: LocalDateTime, val nivel: Int)
        val validos = (0 until lista.length()).mapNotNull { i ->
            val o = lista.getJSONObject(i)
            val ini = runCatching { LocalDateTime.parse(o.optString("inicio").take(16), fmt) }.getOrNull() ?: return@mapNotNull null
            val fim = runCatching { LocalDateTime.parse(o.optString("fim").take(16), fmt) }.getOrNull() ?: return@mapNotNull null
            if (fim.isBefore(agora)) null else A(o, ini, fim, o.optString("nivel").toIntOrNull() ?: 0)
        }
        val valendo = validos.filter { !it.ini.isAfter(agora) }
        val escolhido = if (valendo.isNotEmpty()) valendo.sortedWith(compareByDescending<A> { it.nivel }.thenBy { it.fim }).first()
                        else validos.sortedWith(compareBy<A> { it.ini }.thenByDescending { it.nivel }).firstOrNull()
                        ?: return null
        val hoje = agora.toLocalDate()
        val hm = DateTimeFormatter.ofPattern("HH:mm")
        val dm = DateTimeFormatter.ofPattern("dd/MM")
        fun dia(d: LocalDateTime) = when (d.toLocalDate()) {
            hoje -> ""; hoje.plusDays(1) -> "amanhã "; else -> "${d.format(dm)} "
        }
        val quando = if (valendo.isNotEmpty()) "até ${dia(escolhido.fim)}${escolhido.fim.format(hm)}"
                     else if (escolhido.ini.toLocalDate() == hoje) "a partir das ${escolhido.ini.format(hm)}"
                     else "${dia(escolhido.ini).trim()} às ${escolhido.ini.format(hm)}"
        val cor = runCatching { android.graphics.Color.parseColor(escolhido.o.optString("cor")) }.getOrDefault(0xFFFFD400.toInt())
        return Alerta("${escolhido.o.optString("descricao")} · ${escolhido.o.optString("severidade")} · $quando", cor)
    }

    /** Previsão salva, só se for da cidade atual. */
    private fun previsao(ctx: Context): JSONObject? {
        val o = prefs(ctx).getString(PREVISAO, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        return if (o.optString("id") == cidadeId(ctx)) o.optJSONObject("om") else null
    }

    fun tela(ctx: Context): Tela? = runCatching {
        val c = cidade(ctx) ?: return null
        val om = previsao(ctx) ?: return null
        val quando = prefs(ctx).getLong(QUANDO, 0)
        val agora = LocalDateTime.now(FUSO)
        val d = om.getJSONObject("daily"); val h = om.getJSONObject("hourly")
        val datas = d.getJSONArray("time")
        val hoje = (0 until datas.length()).firstOrNull { datas.getString(it) == agora.toLocalDate().toString() } ?: return null

        // Tempo de agora: o recém-baixado; depois de 45 min, o da hora em que estamos.
        val atual = om.optJSONObject("current")
        val recente = atual != null && System.currentTimeMillis() - quando < 45 * 60_000
        val k = hoje * 24 + agora.hour
        val temp = if (recente) atual!!.getDouble("temperature_2m") else h.getJSONArray("temperature_2m").getDouble(k)
        val codigo = if (recente) atual!!.getInt("weather_code") else h.getJSONArray("weather_code").getInt(k)
        val sol = (if (recente) atual!!.getInt("is_day") else h.getJSONArray("is_day").getInt(k)) == 1

        val nascer = LocalDateTime.parse(d.getJSONArray("sunrise").getString(hoje))
        val ocaso = LocalDateTime.parse(d.getJSONArray("sunset").getString(hoje))
        val noite = agora.isBefore(nascer) || !agora.isBefore(ocaso)
        val max = d.getJSONArray("temperature_2m_max"); val min = d.getJSONArray("temperature_2m_min")

        val dias = (hoje + 1 until datas.length()).take(4).filter { !max.isNull(it) && !min.isNull(it) }.map { i ->
            val nome = LocalDate.parse(datas.getString(i)).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.forLanguageTag("pt-BR"))
            Dia(
                abrev = nome.take(3).replaceFirstChar { it.uppercase() },
                max = max.getDouble(i).roundToInt(), min = min.getDouble(i).roundToInt(),
                icone = icone(d.getJSONArray("weather_code").optInt(i, 3), true),
            )
        }
        Tela(
            cidade = c.optString("nome"), uf = c.optString("uf"),
            temp = temp.roundToInt(), max = max.getDouble(hoje).roundToInt(), min = min.getDouble(hoje).roundToInt(),
            resumo = descricao(codigo, sol), icone = icone(codigo, sol),
            cena = "cena_${if (noite) "noite" else "dia"}_${cenario(codigo, temp.roundToInt())}",
            dias = dias, atualizado = quando,
            alerta = proximoAlerta(prefs(ctx).getString(AVISOS, null)),
        )
    }.getOrNull()

    data class Resumo(val max: Int, val min: Int, val periodos: List<Periodo>)

    /** Hoje em manhã, tarde e noite, para o resumo da manhã. Nulo se a previsão salva não tiver o dia de hoje. */
    fun resumoDeHoje(ctx: Context): Resumo? = runCatching {
        val om = previsao(ctx) ?: return null
        val d = om.getJSONObject("daily"); val h = om.getJSONObject("hourly")
        val datas = d.getJSONArray("time"); val data = LocalDate.now(FUSO).toString()
        val hoje = (0 until datas.length()).firstOrNull { datas.getString(it) == data } ?: return null
        val temps = h.getJSONArray("temperature_2m"); val cods = h.getJSONArray("weather_code")
        val periodos = listOf(Triple("Manhã", 6, 11), Triple("Tarde", 12, 17), Triple("Noite", 18, 23)).map { (nome, de, ate) ->
            val horas = (hoje * 24 + de..hoje * 24 + ate)
            val t = horas.map { temps.getDouble(it) }
            val codigo = codigoDoPeriodo(horas.map { cods.getInt(it) })
            Periodo(nome, t.max().roundToInt(), t.min().roundToInt(), codigo, descricao(codigo, de < 18))
        }
        Resumo(d.getJSONArray("temperature_2m_max").getDouble(hoje).roundToInt(),
            d.getJSONArray("temperature_2m_min").getDouble(hoje).roundToInt(), periodos)
    }.getOrNull()

    // ---------- mesmas regras das telas (web/app.js: periodoDasHoras, TEMPO_OMM, DESENHO_TEMPO, cenario) ----------

    /** Se chove em alguma hora, vale a chuva mais forte; se não, o céu mais frequente. */
    fun codigoDoPeriodo(codigos: List<Int>): Int = codigos.filter { it >= 51 }.maxOrNull()
        ?: codigos.groupingBy { it }.eachCount().entries.sortedWith(compareByDescending<Map.Entry<Int, Int>> { it.value }.thenByDescending { it.key }).first().key

    fun descricao(codigo: Int, sol: Boolean): String = when (codigo) {
        0 -> "Céu limpo"; 1 -> if (sol) "Predomínio de sol" else "Poucas nuvens"; 2 -> "Parcialmente nublado"; 3 -> "Nublado"
        45 -> "Nevoeiro"; 48 -> "Nevoeiro com geada"
        51 -> "Garoa fraca"; 53 -> "Garoa"; 55 -> "Garoa forte"; 56, 57 -> "Garoa congelante"
        61 -> "Chuva fraca"; 63 -> "Chuva"; 65 -> "Chuva forte"; 66, 67 -> "Chuva congelante"
        71 -> "Neve fraca"; 73 -> "Neve"; 75 -> "Neve forte"; 77 -> "Grãos de neve"; 85, 86 -> "Pancadas de neve"
        80 -> "Pancadas de chuva fracas"; 81 -> "Pancadas de chuva"; 82 -> "Pancadas de chuva fortes"
        95 -> "Trovoadas"; 96, 99 -> "Trovoadas com granizo"
        else -> "Sem descrição"
    }

    @DrawableRes
    private fun icone(codigo: Int, sol: Boolean): Int = when (codigo) {
        0, 1 -> if (sol) R.drawable.ceu_sol else R.drawable.ceu_lua
        2 -> if (sol) R.drawable.ceu_sol_nuvem else R.drawable.ceu_lua_nuvem
        45, 48 -> R.drawable.ceu_neblina
        in 51..57 -> R.drawable.ceu_garoa
        in 61..67, 82 -> R.drawable.ceu_chuva
        in 71..77, 85, 86 -> R.drawable.ceu_neve
        80, 81 -> if (sol) R.drawable.ceu_pancadas else R.drawable.ceu_pancadas_noite
        in 95..99 -> R.drawable.ceu_trovoada
        else -> R.drawable.ceu_nuvem
    }

    fun cenario(codigo: Int, temp: Int): String = when {
        codigo == 96 || codigo == 99 -> "granizo"
        codigo == 95 -> "tempestade"
        codigo in 71..77 || codigo == 85 || codigo == 86 -> "neve"
        codigo in listOf(65, 67, 81, 82) -> "chuva_forte"
        codigo >= 51 -> "chuvoso"
        codigo == 48 || (codigo <= 2 && temp <= 3) -> "geada"
        codigo == 45 -> "neblina"
        codigo == 3 -> "nublado"
        codigo == 2 -> "parcial"
        codigo <= 1 -> "ensolarado"
        else -> "parcial"
    }
}
