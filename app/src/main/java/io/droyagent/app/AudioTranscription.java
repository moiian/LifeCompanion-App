package io.droyagent.app;

import android.content.Context;
import java.io.*;
import java.nio.file.*;
import java.util.concurrent.CompletableFuture;
import org.json.JSONObject;

/** Read-only status for legacy clients. No audio/model files are opened on startup. */
final class AudioTranscription {
    private static final AudioTranscription OFF = new AudioTranscription();
    static AudioTranscription get(Context context) { return OFF; }
    void initialize() {}
    boolean hasActiveJobs() { return false; }
    void stopAll(String reason) {}
    void cancelStart(String owner, String requestId) {}
    void stopOwner(String owner) {}
    CompletableFuture<Void> completion(String id, String owner) { throw unavailable(); }
    private static UnsupportedOperationException unavailable() {
        return new UnsupportedOperationException(NativeLocale.text("本地语音识别已停用", "Local speech recognition is disabled"));
    }
    JSONObject requestFromUi(JSONObject args) throws Exception { return request(args, "ui"); }
    JSONObject request(JSONObject args, String owner, String id) throws Exception { return request(args, owner); }
    JSONObject request(JSONObject args, String owner) throws Exception {
        if (owner == null || owner.isBlank()) throw new SecurityException("Missing caller");
        return switch (args.getString("operation")) {
            case "preparation", "cancel_preparation" -> uiStatus();
            default -> throw unavailable();
        };
    }
    JSONObject uiStatus() throws Exception {
        return new JSONObject().put("ready", false).put("state", "disabled").put("status", "disabled")
            .put("stage", "disabled").put("downloadedBytes", 0).put("totalBytes", 0).put("error", JSONObject.NULL);
    }
    static File controlledFile(File files,File cache,String value) throws IOException {
        Path requested=Paths.get(value);
        if(!requested.isAbsolute()) throw new IOException(io.droyagent.app.NativeLocale.text("转录文件必须是应用内绝对路径", "The transcription file must use an absolute path within the app"));
        Path path=requested.normalize();
        for(File allowed:new File[]{files,cache}) {
            Path rawRoot=allowed.toPath().toAbsolutePath().normalize(); Path realRoot=rawRoot.toRealPath();
            Path root=path.startsWith(rawRoot) ? rawRoot : path.startsWith(realRoot) ? realRoot : null;
            if(root==null) continue;
            Path current=root;
            for(Path part:root.relativize(path)) { current=current.resolve(part); if(Files.isSymbolicLink(current)) throw new IOException(io.droyagent.app.NativeLocale.text("转录不读取符号链接", "Transcription does not read symbolic links")); }
            Path real=path.toRealPath();
            if(!real.startsWith(realRoot) || !Files.isRegularFile(real,LinkOption.NOFOLLOW_LINKS)) throw new IOException(io.droyagent.app.NativeLocale.text("转录文件超出应用范围", "The transcription file is outside the app's allowed scope"));
            if(Files.size(real)>2L*1024*1024*1024) throw new IOException(io.droyagent.app.NativeLocale.text("转录文件超过 2 GiB", "The transcription file exceeds 2 GiB"));
            return real.toFile();
        }
        throw new IOException(io.droyagent.app.NativeLocale.text("转录只接受应用内已选择或保存的音频", "Local transcription accepts only audio selected or saved within the app"));
    }

}
