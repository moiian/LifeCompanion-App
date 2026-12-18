package io.droyagent.app.embedding;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.File;
import android.content.res.AssetFileDescriptor;
import android.os.ParcelFileDescriptor;
import android.system.Os;
import android.system.OsConstants;
import java.io.FileDescriptor;
import java.io.IOException;
import java.util.UUID;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;

import java.util.Iterator;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

/** Private inference endpoint. The product service remains the authority for memory ownership. */
public final class EmbeddingRuntime {
    public static final String MODEL = "intfloat/multilingual-e5-small";
    public static final int DIMENSIONS = 384;
    private static EmbeddingRuntime instance;
    private final Context context;
    private final EmbeddingQueue queue = new EmbeddingQueue();
    private NativeEmbeddingEngine engine;
    private JSONObject manifest;

    public static synchronized EmbeddingRuntime get(Context context) {
        if (instance == null) instance = new EmbeddingRuntime(context.getApplicationContext());
        return instance;
    }
    private EmbeddingRuntime(Context context) { this.context = context; }
    public static synchronized void cancelAllIfCreated() { if (instance != null) instance.queue.cancelAll(); }

    public JSONObject request(JSONObject input) throws Exception {
        String operation = input.getString("operation");
        if (operation.equals("status")) {
            fields(input, "operation");
            try {
                // Status may initialize the model too: use the same bounded, cancellable worker.
                queue.execute("native-status", UUID.randomUUID().toString(), 120000,
                    () -> { ensureEngine(); return null; });
                JSONObject model = modelManifest();
                return new JSONObject().put("ready", true).put("model", MODEL).put("dimensions", DIMENSIONS)
                    .put("fingerprint", model.getString("fingerprint"));
            } catch (Exception | LinkageError unavailable) {
                return new JSONObject().put("ready", false).put("model", MODEL).put("dimensions", DIMENSIONS)
                    .put("reason", "EMBEDDING_MODEL_UNAVAILABLE");
            }
        }
        String space = identity(input.getString("memorySpaceId"));
        String requestId = identity(input.getString("requestId"));
        if (operation.equals("cancel")) {
            fields(input, "operation", "memorySpaceId", "requestId");
            return new JSONObject().put("cancelled", queue.cancel(space, requestId));
        }
        if (!operation.equals("embed")) throw new IllegalArgumentException("EMBEDDING_INVALID_OPERATION");
        fields(input, "operation", "requestId", "memorySpaceId", "epoch", "role", "texts", "deadlineAt");
        Object epochValue = input.get("epoch");
        if (!(epochValue instanceof Number number) || number.longValue() < 0 || number.doubleValue() != number.longValue())
            throw new IllegalArgumentException("EMBEDDING_INVALID_EPOCH");
        long epoch = number.longValue();
        String role = input.getString("role");
        if (!role.equals("query") && !role.equals("document")) throw new IllegalArgumentException("EMBEDDING_INVALID_ROLE");
        Object deadlineValue = input.get("deadlineAt");
        if (!(deadlineValue instanceof Number deadline) || deadline.doubleValue() != deadline.longValue())
            throw new IllegalArgumentException("EMBEDDING_DEADLINE");
        long remaining = deadline.longValue() - System.currentTimeMillis();
        JSONArray texts = input.getJSONArray("texts");
        if (texts.length() < 1 || texts.length() > 4) throw new IllegalArgumentException("EMBEDDING_INVALID_INPUT");
        String[] prepared = new String[texts.length()];
        for (int i = 0; i < texts.length(); ++i) {
            if (!(texts.get(i) instanceof String text) || text.isBlank()) throw new IllegalArgumentException("EMBEDDING_INVALID_INPUT");
            if (text.getBytes(StandardCharsets.UTF_8).length > 16384) throw new IllegalArgumentException("EMBEDDING_INVALID_INPUT");
            prepared[i] = (role.equals("query") ? "query: " : "passage: ") + text;
        }
        return queue.execute(space, requestId, remaining, () -> {
            try { ensureEngine(); }
            catch (InterruptedException cancelled) { throw cancelled; }
            catch (Exception | LinkageError unavailable) {
                // Companion memory falls back to keyword search on this protocol code.
                throw new IllegalStateException("EMBEDDING_MODEL_UNAVAILABLE", unavailable);
            }
            JSONArray vectors = new JSONArray();
            for (String text : prepared) {
                if (Thread.currentThread().isInterrupted()) throw new InterruptedException("EMBEDDING_CANCELLED");
                float[] vector = engine.embed(text);
                if (vector.length != DIMENSIONS) throw new IllegalStateException("EMBEDDING_OUTPUT_SHAPE");
                JSONArray values = new JSONArray();
                for (float value : vector) {
                    if (!Float.isFinite(value)) throw new IllegalStateException("EMBEDDING_OUTPUT_INVALID");
                    values.put((double) value);
                }
                vectors.put(values);
            }
            return new JSONObject().put("requestId", requestId).put("memorySpaceId", space).put("epoch", epoch)
                .put("model", MODEL).put("dimensions", DIMENSIONS).put("fingerprint", modelManifest().getString("fingerprint"))
                .put("vectors", vectors);
        });
    }

    private synchronized JSONObject modelManifest() throws Exception {
        if (manifest != null) return manifest;
        try (InputStream stream = context.getAssets().open("embedding/e5-small/manifest.json")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096]; int count;
            while ((count = stream.read(buffer)) != -1) bytes.write(buffer, 0, count);
            JSONObject value = new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
            if (!MODEL.equals(value.getString("id")) || value.getInt("dimensions") != DIMENSIONS
                || value.getInt("maxTokens") != 512 || !NativeEmbeddingEngine.FINGERPRINT.equals(value.getString("fingerprint")))
                throw new IllegalStateException("EMBEDDING_MODEL_INVALID");
            manifest = value;
            return value;
        }
    }
    private synchronized void ensureEngine() throws Exception {
        if (engine != null) return;
        modelManifest();
        String dir = "embedding/e5-small/";
        // openFd is available on STORED assets. Hold both descriptors through synchronous JNI init.
        AssetFileDescriptor m;
        try { m = context.getAssets().openFd(dir + "model.onnx"); }
        catch (IOException notStored) { loadStreamFallback(dir); return; }
        try (AssetFileDescriptor model = m) {
            AssetFileDescriptor t;
            try { t = context.getAssets().openFd(dir + "sentencepiece.bpe.model"); }
            catch (IOException notStored) { loadStreamFallback(dir); return; }
            try (AssetFileDescriptor pieces = t) { publish(new NativeEmbeddingEngine(model, pieces)); }
        }
        // Native session and tokenizer exist, with both immutable mapped ranges hash-verified.
        engine.reclaimVerifiedLegacy(context.getNoBackupFilesDir().getAbsolutePath());
    }

    private void publish(NativeEmbeddingEngine candidate) throws InterruptedException {
        if (Thread.currentThread().isInterrupted()) {
            candidate.close();
            throw new InterruptedException("EMBEDDING_CANCELLED");
        }
        engine = candidate;
    }

    private void loadStreamFallback(String dir) throws Exception {
        // A compressed/split-APK fallback is explicit and bounded. No persistent model copy,
        // no allocation proportional to model size on the Java heap, no legacy reclamation.
        try (AssetFileDescriptor model = anonymousCopy(dir + "model.onnx", NativeEmbeddingEngine.MODEL_BYTES);
             AssetFileDescriptor pieces = anonymousCopy(dir + "sentencepiece.bpe.model", NativeEmbeddingEngine.PIECES_BYTES)) {
            publish(new NativeEmbeddingEngine(model, pieces));
        }
    }

    private AssetFileDescriptor anonymousCopy(String asset, long expected) throws Exception {
        String path = new File(context.getCacheDir(), "e5-" + UUID.randomUUID()).getAbsolutePath();
        FileDescriptor raw = Os.open(path, OsConstants.O_CREAT | OsConstants.O_EXCL | OsConstants.O_RDWR
                | OsConstants.O_NOFOLLOW | OsConstants.O_CLOEXEC, 0600);
        try {
            Os.remove(path); // no named temporary survives a stream or verification failure
            try (InputStream input = context.getAssets().open(asset);
                 ParcelFileDescriptor.AutoCloseOutputStream out =
                     new ParcelFileDescriptor.AutoCloseOutputStream(ParcelFileDescriptor.dup(raw))) {
                byte[] block = new byte[65536];
                long left = expected;
                while (left > 0) {
                    if (Thread.currentThread().isInterrupted()) throw new InterruptedException("EMBEDDING_CANCELLED");
                    int n = input.read(block, 0, (int)Math.min(left, block.length));
                    if (n <= 0) throw new IOException("EMBEDDING_MODEL_INVALID");
                    out.write(block, 0, n);
                    left -= n;
                }
                if (input.read() != -1) throw new IOException("EMBEDDING_MODEL_INVALID");
            }
            return new AssetFileDescriptor(ParcelFileDescriptor.dup(raw), 0, expected);
        } finally { Os.close(raw); }
    }
    private static String identity(String value) {
        if (!value.matches("[A-Za-z0-9_-]{1,160}")) throw new IllegalArgumentException("EMBEDDING_INVALID_ID");
        return value;
    }
    private static void fields(JSONObject input, String... allowed) {
        Set<String> keys = Set.of(allowed);
        for (Iterator<String> iterator = input.keys(); iterator.hasNext();) if (!keys.contains(iterator.next()))
            throw new IllegalArgumentException("EMBEDDING_INVALID_INPUT");
    }
}
