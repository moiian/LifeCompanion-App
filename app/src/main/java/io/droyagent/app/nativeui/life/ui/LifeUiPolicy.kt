package io.droyagent.app.nativeui.life.ui

/** Presentation decisions only. Business state and permissions come from the service. */
internal object LifeUiPolicy {
    fun gridColumns(widthDp:Float,fontScale:Float,list:Boolean):Int =
        if(list) 1 else if(widthDp < 270f || fontScale >= 1.8f) 1
        else if(widthDp < 330f || fontScale >= 1.3f) 2 else 3

    fun celebrate(changed:Boolean,kind:String):Boolean = changed && kind == "redeem"
    fun soundBlock(enabled:Boolean):String? = if(enabled) null else "app_disabled"
    fun canConfirmSync(ready:Boolean,busy:Boolean):Boolean = ready && !busy
}
