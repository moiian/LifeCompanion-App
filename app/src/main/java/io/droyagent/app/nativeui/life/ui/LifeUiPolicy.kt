package io.droyagent.app.nativeui.life.ui

/** Presentation decisions only. Business state and permissions come from the service. */
internal object LifeUiPolicy {
    fun gridColumns(widthDp:Float,fontScale:Float,list:Boolean):Int =
        if(list) 1 else if(widthDp < 270f || fontScale >= 1.8f) 1
        else if(widthDp < 330f || fontScale >= 1.3f) 2 else 3

    fun celebrate(changed:Boolean,kind:String):Boolean = changed && kind == "redeem"
    /** Preserve both the app preference and system sonification/silent/DND gates. */
    fun soundBlock(enabled:Boolean,normalRinger:Boolean,systemAudible:Boolean,dndAllows:Boolean,touchSounds:Boolean):String? = when {
        !enabled -> "app_disabled"
        !normalRinger -> "ringer_silent"
        !systemAudible -> "system_volume_zero"
        !dndAllows -> "dnd_or_unknown"
        !touchSounds -> "system_sounds_disabled"
        else -> null
    }
    fun canConfirmSync(ready:Boolean,busy:Boolean):Boolean = ready && !busy
}
