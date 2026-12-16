package io.droyagent.app.nativeui.life.ui

import io.droyagent.app.R
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import android.util.Log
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
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal fun JSONObject.objects(key:String):List<JSONObject> =
    optJSONArray(key)?.let { a -> (0 until a.length()).mapNotNull { a.optJSONObject(it) } }.orEmpty()
internal fun JSONObject.strings(key:String):List<String> =
    optJSONArray(key)?.let { a -> (0 until a.length()).mapNotNull { i -> a.optString(i).takeIf(String::isNotBlank) } }.orEmpty()
internal fun JSONObject.textOrNull(key:String):String? =
    if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() }
internal fun JSONObject.copyJson() = JSONObject(toString())
internal fun JSONObject.nextOffset():Int? = if (isNull("next_offset")) null else optInt("next_offset")
internal fun signed(n:Int) = if (n > 0) "+$n" else n.toString()

internal class LifeWords(val chinese:Boolean,private val resources:android.content.res.Resources) {
    fun r(id:Int):String = resources.getString(id)
    fun group(id:String) = when(id) {
        "general" -> r(R.string.life_u_68cfc1e3)
        "health" -> r(R.string.life_u_2133ae29)
        "sports" -> r(R.string.life_u_49b15e34)
        "study" -> r(R.string.life_u_99248ed8)
        "life" -> r(R.string.life_u_9064b96d)
        "feedback" -> r(R.string.life_u_bd9ef927)
        else -> id
    }
    fun action(kind:String) = when(kind) {
        "complete" -> r(R.string.life_u_360a4c3f)
        "undo" -> r(R.string.life_u_34671017)
        "redeem" -> r(R.string.life_u_e2dfedf6)
        "refund" -> r(R.string.life_u_3befa370)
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
        "LIFE_TASK_FULL" -> r(R.string.life_u_4500c85c)
        "LIFE_STALE_DAY","LIFE_STALE_PLAN","LIFE_PLAN_CONFLICT","LIFE_HISTORY_CONFLICT" ->
            r(R.string.life_u_5dc1c25c)
        "LIFE_REWARD_CONFLICT","LIFE_REWARD_NOT_FOUND","LIFE_ALREADY_REFUNDED","LIFE_REWARD_BALANCE" ->
            r(R.string.life_u_0b6486fd)
        "LIFE_SYNC_PENDING","LIFE_GIT_UNCONFIRMED" ->
            r(R.string.life_u_83db8f12)
        "LIFE_SYNC_CONFLICT","LIFE_GIT_CONFLICT","LIFE_LEDGER_CONFLICT","LIFE_REQUIREMENTS_CONFLICT","LIFE_SAMPLE_ID_CONFLICT","LIFE_ZONE_CONFLICT" ->
            r(R.string.life_u_e3575598)
        "LIFE_HISTORY_FULL","LIFE_REWARD_LIMIT","LIFE_FEEDBACK_TOO_LARGE" ->
            r(R.string.life_u_154da3a3)
        "LIFE_INVALID_DOCUMENT","LIFE_SCHEMA_UNSUPPORTED","LIFE_PLAN_SCHEMA_DOWNGRADE" ->
            r(R.string.life_u_09d26735)
        "LIFE_GIT_AUTH","LIFE_GIT_PRIVATE","LIFE_GIT_CONFIG","DATA_REPOSITORY_UNCONFIGURED" ->
            r(R.string.life_u_a73db80b)
        "LIFE_GIT_NETWORK","LIFE_GIT_HTTP","LIFE_GIT_RATE" ->
            r(R.string.life_u_09372324)
        else -> r(R.string.life_u_1e6722ca)
    }
}
@Composable internal fun lifeWords():LifeWords {
    val locale=LocalConfiguration.current.locales[0]
    val resources=androidx.compose.ui.platform.LocalContext.current.resources
    return remember(locale,resources) { LifeWords(locale.language == "zh",resources) }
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

/** Kenney Interface Sounds (1.0), CC0. See res/raw/life_tabler_notice.txt.
 * Play only for a real successful action; respect silent/vibrate/DND and system volume. */
internal fun playLifeChime(context:Context,enabled:Boolean,reward:Boolean) {
    // A committed receipt owns this short-lived playback, not the Composable's
    // coroutine scope. The main looper receives MediaPlayer completion/error.
    val app=context.applicationContext
    val handler=Handler(Looper.getMainLooper())
    val kind=if(reward) "reward" else "check_in"
    fun trace(reason:String) { Log.d("LifeChime","kind=$kind reason=$reason") }
    fun gate():String? {
        if(!enabled)return "app_disabled"
        val am=app.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val nm=app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        return LifeUiPolicy.soundBlock(enabled,
            am.ringerMode==AudioManager.RINGER_MODE_NORMAL,
            am.getStreamVolume(AudioManager.STREAM_SYSTEM)>0,
            nm.currentInterruptionFilter==NotificationManager.INTERRUPTION_FILTER_ALL,
            android.provider.Settings.System.getInt(app.contentResolver,
                android.provider.Settings.System.SOUND_EFFECTS_ENABLED,1)!=0)
    }
    val play=Runnable {
        var player:MediaPlayer?=null
        var released=false
        lateinit var timeout:Runnable
        fun finish(reason:String) {
            if(released)return
            released=true
            handler.removeCallbacks(timeout)
            try { player?.release() } catch(_:Exception) { trace("release_failed") }
            player=null
            trace(reason)
        }
        timeout=Runnable { finish("timeout") }
        try {
            val blocked=gate()
            if(blocked!=null){trace(blocked);return@Runnable}
            val audio=MediaPlayer()
            player=audio
            audio.setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
            val sound=if(reward) R.raw.life_reward_success else R.raw.life_checkin_success
            app.resources.openRawResourceFd(sound).use { fd ->
                audio.setDataSource(fd.fileDescriptor,fd.startOffset,fd.length)
            }
            audio.setOnCompletionListener { finish("completed") }
            audio.setOnErrorListener { _,_,_ -> finish("player_error");true }
            audio.setOnPreparedListener { ready ->
                if(!released)try {
                    val reason=gate()
                    if(reason!=null)finish(reason)
                    else {
                        ready.setVolume(.45f,.45f)
                        ready.start()
                        trace("started")
                    }
                } catch(_:Exception) { finish("start_failed") }
            }
            // Bound native resource lifetime even if an OEM never calls back.
            handler.postDelayed(timeout,5000L)
            audio.prepareAsync()
        } catch(_:Exception) { finish("prepare_failed") }
    }
    if(Looper.myLooper()==Looper.getMainLooper())play.run() else handler.post(play)
}
