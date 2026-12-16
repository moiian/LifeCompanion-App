package io.droyagent.app.nativeui.life.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LifeUiPolicyTest {
    @Test fun adaptiveGrid() {
        assertEquals(3,LifeUiPolicy.gridColumns(380f,1f,false))
        assertEquals(2,LifeUiPolicy.gridColumns(320f,1f,false))
        assertEquals(1,LifeUiPolicy.gridColumns(260f,1f,false))
        assertEquals(2,LifeUiPolicy.gridColumns(380f,1.4f,false))
        assertEquals(1,LifeUiPolicy.gridColumns(380f,1.8f,false))
        assertEquals(1,LifeUiPolicy.gridColumns(600f,1f,true))
    }

    @Test fun onlyNewRedemptionsCelebrate() {
        assertTrue(LifeUiPolicy.celebrate(true,"redeem"))
        assertFalse(LifeUiPolicy.celebrate(false,"redeem"))
        assertFalse(LifeUiPolicy.celebrate(true,"refund"))
        assertFalse(LifeUiPolicy.celebrate(true,"complete"))
    }

    @Test fun soundRespectsIndependentGates() {
        assertEquals(null,LifeUiPolicy.soundBlock(true,true,true,true,true))
        assertEquals("app_disabled",LifeUiPolicy.soundBlock(false,true,true,true,true))
        assertEquals("ringer_silent",LifeUiPolicy.soundBlock(true,false,true,true,true))
        assertEquals("system_volume_zero",LifeUiPolicy.soundBlock(true,true,false,true,true))
        assertEquals("dnd_or_unknown",LifeUiPolicy.soundBlock(true,true,true,false,true))
        assertEquals("system_sounds_disabled",LifeUiPolicy.soundBlock(true,true,true,true,false))
    }

    @Test fun onlyReadyIdlePreviewCanConfirm() {
        for(ready in listOf(false,true)) for(busy in listOf(false,true))
            assertEquals(ready&&!busy,LifeUiPolicy.canConfirmSync(ready,busy))
    }
}
