package io.droyagent.app.nativeui.life.ui

import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.PI
import kotlin.math.sin

internal fun JSONObject.objects(key:String):List<JSONObject> =
    optJSONArray(key)?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }.orEmpty()
internal fun JSONObject.strings(key:String):List<String> =
    optJSONArray(key)?.let { a -> (0 until a.length()).mapNotNull { i -> a.optString(i).takeIf(String::isNotBlank) } }.orEmpty()
internal fun JSONObject.textOrNull(key:String):String? =
    if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() }
internal fun JSONObject.copyJson() = JSONObject(toString())
internal fun JSONObject.nextOffset():Int? = if (isNull("next_offset")) null else optInt("next_offset")
internal fun signed(n:Int) = if (n > 0) "+$n" else n.toString()

internal class LifeWords(val chinese:Boolean) {
    fun t(zh:String,en:String) = if (chinese) zh else en
    fun group(id:String) = when(id) {
        "general" -> t("通用","General")
        "health" -> t("健康","Health")
        "sports" -> t("运动","Sports")
        "study" -> t("工作学习","Work & study")
        "life" -> t("生活娱乐","Life & leisure")
        "feedback" -> t("反馈","Feedback")
        else -> id
    }
    fun action(kind:String) = when(kind) {
        "complete" -> t("打卡","Check-in")
        "undo" -> t("撤销打卡","Undo check-in")
        "redeem" -> t("兑换","Redeem")
        "refund" -> t("撤销兑换","Refund")
        else -> kind
    }
    fun date(day:String):String = try {
        val d=LocalDate.parse(day)
        d.format(DateTimeFormatter.ofPattern(if(chinese) "M月d日 EEE" else "MMM d, EEE",if(chinese) Locale.SIMPLIFIED_CHINESE else Locale.ENGLISH))
    } catch (_:Exception) { day }
    fun time(at:String,zone:String):String = try {
        Instant.parse(at).atZone(ZoneId.of(zone)).format(DateTimeFormatter.ofPattern("HH:mm"))
    } catch (_:Exception) { at }
    fun error(code:String):String = when(code) {
        "LIFE_TASK_FULL" -> t("已完成全部次数。请刷新。","Target already reached. Refresh.")
        "LIFE_STALE_DAY","LIFE_STALE_PLAN","LIFE_PLAN_CONFLICT","LIFE_HISTORY_CONFLICT" ->
            t("数据已变化，请刷新后重新操作。","Data changed. Refresh and try again.")
        "LIFE_REWARD_CONFLICT","LIFE_REWARD_NOT_FOUND","LIFE_ALREADY_REFUNDED","LIFE_REWARD_BALANCE" ->
            t("奖励或余额已变化，请刷新后重试。","Reward or balance changed. Refresh and try again.")
        "LIFE_SYNC_PENDING","LIFE_GIT_UNCONFIRMED" ->
            t("上次同步结果待核验，请进入数据同步处理。","Previous sync is unconfirmed. Open Data sync to verify.")
        "LIFE_SYNC_CONFLICT","LIFE_GIT_CONFLICT","LIFE_LEDGER_CONFLICT","LIFE_REQUIREMENTS_CONFLICT","LIFE_SAMPLE_ID_CONFLICT","LIFE_ZONE_CONFLICT" ->
            t("数据冲突，原始数据保留。请重新比较。","Data conflict. Original data retained; compare again.")
        "LIFE_HISTORY_FULL","LIFE_REWARD_LIMIT","LIFE_FEEDBACK_TOO_LARGE" ->
            t("达到数据容量上限，记录未截断。","Data capacity reached; records have not been truncated.")
        "LIFE_INVALID_DOCUMENT","LIFE_SCHEMA_UNSUPPORTED","LIFE_PLAN_SCHEMA_DOWNGRADE" ->
            t("格式或版本无效，请核对输入。","Invalid format or version; check the input.")
        "LIFE_GIT_AUTH","LIFE_GIT_PRIVATE","LIFE_GIT_CONFIG","DATA_REPOSITORY_UNCONFIGURED" ->
            t("仓库授权不可用，请检查应用设置中的数据仓库。","Repository authorization unavailable. Check Data repository in app settings.")
        "LIFE_GIT_NETWORK","LIFE_GIT_HTTP","LIFE_GIT_RATE" ->
            t("网络或 GitHub 请求失败，请检查连接。","Network or GitHub request failed. Check the connection.")
        else -> t("操作未完成，请刷新核对状态。","Operation not completed. Refresh to verify.")
    }
}
@Composable internal fun lifeWords():LifeWords {
    val locale=LocalConfiguration.current.locales[0]
    return remember(locale) { LifeWords(locale.language == "zh") }
}
internal data class LifePalette(val bg:Color,val card:Color,val text:Color,val muted:Color,val line:Color,val primary:Color,
    val tint:Color,val done:Color,val green:Color,val gold:Color,val dark:Boolean)
internal val LocalLifePalette = staticCompositionLocalOf {
    LifePalette(Color(0xFFEAF2F0),Color.White,Color(0xFF283332),Color(0xFF526361),Color(0xFFDBE4E1),
        Color(0xFF4279A6),Color(0xFFE1EEF9),Color(0xFFE1F0E4),Color(0xFF377650),Color(0xFF805D0D),false)
}
@Composable internal fun LifeStyle(content:@Composable ()->Unit) {
    val dark=MaterialTheme.colorScheme.surface.luminance()<0.45f
    val p=if(dark) LifePalette(Color(0xFF1C2527),Color(0xFF283437),Color(0xFFEDF2EF),Color(0xFFA6B6B4),
        Color(0xFF3B484A),Color(0xFF83B9E4),Color(0xFF314C60),Color(0xFF2A4435),Color(0xFF99D4A8),Color(0xFFF5D37C),true)
    else LifePalette(Color(0xFFEAF2F0),Color.White,Color(0xFF283332),Color(0xFF526361),Color(0xFFDBE4E1),
        Color(0xFF4279A6),Color(0xFFE1EEF9),Color(0xFFE1F0E4),Color(0xFF377650),Color(0xFF805D0D),false)
    val original=MaterialTheme.colorScheme
    CompositionLocalProvider(LocalLifePalette provides p) {
        MaterialTheme(colorScheme=original.copy(primary=p.primary,onPrimary=if(dark) Color(0xFF182C3A) else Color.White,
            surface=p.card,onSurface=p.text,onSurfaceVariant=p.muted,surfaceVariant=p.tint,background=p.bg,onBackground=p.text,
            primaryContainer=p.tint,onPrimaryContainer=p.text,outline=p.line,secondaryContainer=p.tint,onSecondaryContainer=p.text)) {
            content()
        }
    }
}
@Composable internal fun LifePanel(modifier:Modifier=Modifier,padding:Int=12,content:@Composable ColumnScope.()->Unit) {
    val p=LocalLifePalette.current
    Surface(modifier.fillMaxWidth(),shape=RoundedCornerShape(12.dp),color=p.card,
        border=androidx.compose.foundation.BorderStroke(1.dp,p.line),shadowElevation=if(p.dark) 0.dp else 1.dp) {
        Column(Modifier.padding(padding.dp),verticalArrangement=Arrangement.spacedBy(6.dp),content=content)
    }
}
@Composable internal fun LifeSmall(text:String,modifier:Modifier=Modifier) {
    Text(text,modifier,color=LocalLifePalette.current.muted,fontSize=12.sp)
}
@Composable internal fun LifeHeading(text:String) {
    Text(text,Modifier.padding(start=3.dp,top=5.dp),color=LocalLifePalette.current.muted,fontSize=13.sp,fontWeight=FontWeight.SemiBold)
}
@Composable internal fun LifeNote(text:String) {
    val p=LocalLifePalette.current
    Text(text,Modifier.fillMaxWidth().clip(RoundedCornerShape(9.dp)).background(p.tint).padding(10.dp),color=p.text,fontSize=13.sp)
}
@Composable internal fun LifeCoins(n:Int,large:Boolean=false,modifier:Modifier=Modifier) {
    Row(modifier,verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(4.dp)) {
        LifeArtwork("coins",if(large) 26.dp else 20.dp)
        Text(n.toString(),fontWeight=FontWeight.SemiBold,fontSize=if(large) 23.sp else 14.sp,color=LocalLifePalette.current.gold)
    }
}
@Composable internal fun LifeTool(glyph:String,label:String,enabled:Boolean=true,onClick:()->Unit) {
    IconButton(onClick=onClick,enabled=enabled,modifier=Modifier.size(48.dp).semantics { contentDescription=label }) {
        Text(glyph,fontSize=23.sp,fontWeight=FontWeight.Medium,color=if(enabled) LocalLifePalette.current.text else LocalLifePalette.current.muted)
    }
}
@Composable internal fun LifeRow(title:String,detail:String="",sub:String="",enabled:Boolean=true,onClick:()->Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled=enabled,onClick=onClick).padding(vertical=9.dp,horizontal=3.dp).heightIn(min=36.dp),
        verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title,fontSize=15.sp,maxLines=2,overflow=TextOverflow.Ellipsis)
            if(sub.isNotBlank()) LifeSmall(sub)
        }
        if(detail.isNotBlank()) LifeSmall(detail,Modifier.widthIn(max=150.dp))
        Text("›",color=LocalLifePalette.current.muted,fontSize=20.sp)
    }
    HorizontalDivider(color=LocalLifePalette.current.line)
}
@Composable internal fun LifeButton(label:String,enabled:Boolean=true,primary:Boolean=false,modifier:Modifier=Modifier,onClick:()->Unit) {
    val p=LocalLifePalette.current
    Button(onClick=onClick,enabled=enabled,modifier=modifier.heightIn(min=48.dp),shape=RoundedCornerShape(9.dp),
        colors=ButtonDefaults.buttonColors(containerColor=if(primary) p.primary else p.tint,
            contentColor=if(primary&&!p.dark) Color.White else p.text)) { Text(label) }
}
@Composable internal fun LifeSegments(labels:List<String>,selected:Int,enabled:Boolean=true,onSelect:(Int)->Unit) {
    val p=LocalLifePalette.current
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(5.dp)) {
        labels.forEachIndexed { i,label ->
            Surface(modifier=Modifier.weight(1f).heightIn(min=48.dp).clip(RoundedCornerShape(8.dp)).clickable(enabled=enabled){onSelect(i)},
                shape=RoundedCornerShape(8.dp),color=if(i==selected) p.tint else p.card,
                border=androidx.compose.foundation.BorderStroke(1.dp,p.line)) {
                Box(Modifier.padding(8.dp),contentAlignment=Alignment.Center) { Text(label,fontSize=13.sp,fontWeight=if(i==selected) FontWeight.SemiBold else FontWeight.Normal) }
            }
        }
    }
}
@Composable internal fun LifeField(label:String,value:String,onChange:(String)->Unit,enabled:Boolean=true,multiline:Boolean=false,max:Int=120) {
    OutlinedTextField(value=value,onValueChange={if(it.length<=max) onChange(it)},modifier=Modifier.fillMaxWidth(),
        label={Text(label)},enabled=enabled,singleLine=!multiline,minLines=if(multiline) 3 else 1,maxLines=if(multiline) 8 else 1,
        shape=RoundedCornerShape(8.dp))
}
@Composable internal fun LifeToggle(label:String,checked:Boolean,enabled:Boolean=true,onChange:(Boolean)->Unit) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp),verticalAlignment=Alignment.CenterVertically) {
        Text(label,Modifier.weight(1f),fontSize=14.sp); Switch(checked=checked,onCheckedChange=onChange,enabled=enabled)
    }
}
internal fun checkInFeedback(view:View,enabled:Boolean,reward:Boolean) {
    if(enabled) view.performHapticFeedback(if(reward && android.os.Build.VERSION.SDK_INT>=30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.CLOCK_TICK)
}

/** Original synthesized short UI chime, no downloaded audio or extra library.
 * Sonification stream obeys system volume; skip in silent/vibrate/DND. */
internal suspend fun playLifeChime(context:Context,enabled:Boolean,reward:Boolean) {
    if(!enabled) return
    withContext(Dispatchers.Default) {
        var track:AudioTrack?=null
        try {
            val am=context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val nm=context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if(am.ringerMode!=AudioManager.RINGER_MODE_NORMAL || am.getStreamVolume(AudioManager.STREAM_SYSTEM)==0 ||
                nm.currentInterruptionFilter!=NotificationManager.INTERRUPTION_FILTER_ALL) return@withContext
            val rate=22050
            val notes=if(reward) intArrayOf(523,659,784,1047) else intArrayOf(740,988)
            val step=rate*90/1000
            val length=rate*140/1000
            val pcm=ShortArray(step*(notes.size-1)+length)
            for((i,freq) in notes.withIndex()) for(j in 0 until length) {
                val env=minOf(1.0,j/(rate*.012))*(1.0-j.toDouble()/length)
                val sample=(sin(2*PI*freq*j/rate)*env*1800).toInt()
                pcm[i*step+j]=(pcm[i*step+j].toInt()+sample).coerceIn(-32768,32767).toShort()
            }
            val audio=AudioTrack.Builder().setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                .setAudioFormat(AudioFormat.Builder().setSampleRate(rate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()).setTransferMode(AudioTrack.MODE_STATIC)
                .setBufferSizeInBytes(pcm.size*2).build()
            track=audio
            if(audio.state==AudioTrack.STATE_INITIALIZED && audio.write(pcm,0,pcm.size)==pcm.size) {
                audio.play();delay(pcm.size*1000L/rate+80)
            }
        } catch(e:CancellationException) { throw e }
        catch(_:Exception) { /* Feedback failure must not undo a committed business event. */ }
        finally { track?.release() }
    }
}
