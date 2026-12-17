package app.precisaodotempo

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.ZoneId

/**
 * Dados que o widget mostra, tirados da previsão do INMET (mesmo JSON que as telas usam).
 * Guardados em SharedPreferences: a cidade vem das telas (ponte JS) e a previsão vem das telas
 * ou da atualização automática (AtualizaWidget).
 */
object WidgetDados {
    private const val PREFS = "pdt"
    private const val CIDADE = "widget_cidade"      // {"id":..., "nome":..., "uf":...}
    private const val PREVISAO = "widget_previsao"  // JSON do INMET para a cidade (sem a chave do código IBGE)
    private const val QUANDO = "widget_quando"
    private const val AVISOS = "widget_avisos"     // [{"descricao","severidade","nivel","cor","inicio","fim"}] já filtrados para a cidade
    private val FUSO: ZoneId = ZoneId.of("America/Sao_Paulo")

    data class Periodo(val nome: String, val max: Int, val min: Int, val resumo: String, val icone: Bitmap?)
    data class Dia(val abrev: String, val max: Int, val min: Int, val icone: Bitmap?)
    data class Alerta(val texto: String, val cor: Int)
    data class Tela(
        val cidade: String, val uf: String, val temp: Int, val max: Int, val min: Int,
        val resumo: String, val icone: Bitmap?, val cena: String, val dias: List<Dia>, val atualizado: Long,
        val alerta: Alerta?,
    )

    fun salvar(ctx: Context, cidadeJson: String?, previsaoJson: String?) {
        val e = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (cidadeJson != null) e.putString(CIDADE, cidadeJson)
        if (previsaoJson != null) e.putString(PREVISAO, previsaoJson).putLong(QUANDO, System.currentTimeMillis())
        e.apply()
    }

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

    /** Baixa a previsão do INMET para a cidade salva. Roda fora da thread principal. */
    fun baixar(ctx: Context): Boolean {
        val id = cidadeId(ctx) ?: return false
        val con = URL("https://apiprevmet3.inmet.gov.br/previsao/$id").openConnection() as HttpURLConnection
        con.connectTimeout = 10_000; con.readTimeout = 15_000
        con.setRequestProperty("User-Agent", "Nimbus/${BuildConfig.VERSION_NAME} (Android; widget)")
        return try {
            if (con.responseCode != 200) return false
            val corpo = con.inputStream.bufferedReader().use { it.readText() }
            val prev = JSONObject(corpo).optJSONObject(id) ?: return false
            salvar(ctx, null, prev.toString())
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

    fun tela(ctx: Context): Tela? {
        val p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val cidade = p.getString(CIDADE, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val prev = p.getString(PREVISAO, null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return null
        val datas = prev.keys().asSequence().toList().sortedBy { d -> d.split("/").let { "${it[2]}${it[1]}${it[0]}" } }
        if (datas.isEmpty()) return null
        val hoje = prev.getJSONObject(datas[0])
        val periodos = listOf("manha" to "Manhã", "tarde" to "Tarde", "noite" to "Noite")
            .mapNotNull { (k, nome) -> hoje.optJSONObject(k)?.let { k to periodo(nome, it) } }.toMap()
        val agora = LocalTime.now(FUSO)
        val chave = if (agora.hour < 12) "manha" else if (agora.hour < 18) "tarde" else "noite"
        val atual = periodos[chave] ?: periodos.values.firstOrNull() ?: periodo("Hoje", hoje)
        val base = hoje.optJSONObject("manha") ?: hoje.optJSONObject("tarde") ?: hoje.optJSONObject("noite") ?: hoje
        val todos = periodos.values.ifEmpty { listOf(atual) }
        val noite = ehNoite(agora, base.optString("nascer"), base.optString("ocaso"))

        val dias = datas.drop(1).take(4).map { d ->
            val o = prev.getJSONObject(d)
            val partes = listOf("manha", "tarde", "noite").mapNotNull { o.optJSONObject(it) }.ifEmpty { listOf(o) }
            val ref = o.optJSONObject("tarde") ?: o.optJSONObject("manha") ?: o
            Dia(
                abrev = ref.optString("dia_semana").split("-")[0].take(3).replaceFirstChar { it.uppercase() },
                max = partes.maxOf { it.optInt("temp_max") }, min = partes.minOf { it.optInt("temp_min") },
                icone = icone(ref.optString("icone")),
            )
        }
        return Tela(
            cidade = cidade.optString("nome"), uf = cidade.optString("uf"),
            temp = atual.max, max = todos.maxOf { it.max }, min = todos.minOf { it.min },
            resumo = atual.resumo, icone = atual.icone,
            cena = "cena_${if (noite) "noite" else "dia"}_${cenario(atual.resumo)}",
            dias = dias, atualizado = p.getLong(QUANDO, 0),
            alerta = proximoAlerta(p.getString(AVISOS, null)),
        )
    }

    private fun periodo(nome: String, o: JSONObject) =
        Periodo(nome, o.optInt("temp_max"), o.optInt("temp_min"), o.optString("resumo"), icone(o.optString("icone")))

    private fun icone(dataUrl: String): Bitmap? = runCatching {
        val b = Base64.decode(dataUrl.substringAfter("base64,"), Base64.DEFAULT)
        BitmapFactory.decodeByteArray(b, 0, b.size)
    }.getOrNull()

    /** Mesma regra das telas (web/app.js, CENARIOS): a ordem importa, o mais forte vence. */
    fun cenario(resumo: String): String {
        val t = resumo.lowercase()
        val regras = listOf(
            Regex("granizo") to "granizo",
            Regex("trovoada") to "tempestade",
            Regex("neve") to "neve",
            Regex("nevoeiro|n[eé]voa") to "neblina",
            Regex("pancada") to "chuva_forte",
            Regex("chuv") to "chuvoso",
            Regex("geada") to "geada",
            Regex("parcialmente|poucas nuvens|muitas nuvens") to "parcial",
            Regex("encoberto|nublado") to "nublado",
            Regex("claro") to "ensolarado",
        )
        return regras.firstOrNull { it.first.containsMatchIn(t) }?.second ?: "parcial"
    }

    private fun ehNoite(agora: LocalTime, nascer: String, ocaso: String): Boolean {
        fun min(s: String) = Regex("(\\d{1,2})h(\\d{2})").find(s)?.destructured?.let { (h, m) -> h.toInt() * 60 + m.toInt() }
        val a = agora.hour * 60 + agora.minute
        return a < (min(nascer) ?: 360) || a >= (min(ocaso) ?: 1080)
    }
}
