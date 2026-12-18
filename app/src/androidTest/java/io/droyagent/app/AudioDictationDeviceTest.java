package io.droyagent.app;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Negative admission check, with no home migration, file access or audio fixture. */
@RunWith(AndroidJUnit4.class)
public final class AudioDictationDeviceTest {
    @Test public void oldDictationRequestDoesNotStartRecognizer() throws Exception {
        android.content.Context context=InstrumentationRegistry.getInstrumentation().getTargetContext();
        AudioTranscription off=AudioTranscription.get(context);
        assertFalse(off.uiStatus().getBoolean("ready"));
        assertThrows(UnsupportedOperationException.class, () -> off.request(new JSONObject().put("operation","transcribe"), "fixture"));
        assertFalse(off.hasActiveJobs());
        assertThrows(UnsupportedOperationException.class, () -> VoiceRuntime.request(context,new JSONObject().put("operation","start")));
    }
}
