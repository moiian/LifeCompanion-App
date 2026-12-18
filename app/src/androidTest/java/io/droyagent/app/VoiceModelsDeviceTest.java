package io.droyagent.app;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** No microphone permission, model downloads or personal files are needed. */
@RunWith(AndroidJUnit4.class)
public final class VoiceModelsDeviceTest {
    @Test public void retiredWakeNeverClaimsInput() throws Exception {
        android.content.Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        VoiceWake wake = VoiceWake.get(context);
        assertFalse(wake.request(new JSONObject().put("operation","wake.status")).getBoolean("enabled"));
        assertFalse(VoiceWake.hasActiveWork(context));
        assertThrows(UnsupportedOperationException.class, () -> wake.request(new JSONObject().put("operation","wake.prepare")));
    }
}
