package io.droyagent.app.embedding;

import android.content.res.AssetFileDescriptor;
import android.os.ParcelFileDescriptor;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** A fixed model session; only the embedding worker may access its native handle. */
public final class NativeEmbeddingEngine implements AutoCloseable {
    private long handle;
    static final String FINGERPRINT = "c52028955be5a63c31953ab1217ae970f88304e0811017c888c371aa0d56ef25";
    static final long MODEL_BYTES = 118346824L, PIECES_BYTES = 5069051L;
    private static final String MODEL_SHA = "dd476dd0c2514e9b9be83aeb3853fac0763e0bdf4a71645407587d77c48a2d88";
    private static final String PIECES_SHA = "cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865";
    public NativeEmbeddingEngine(AssetFileDescriptor model, AssetFileDescriptor pieces) {
        System.loadLibrary("droy_embedding");
        handle = nativeLoad(model.getParcelFileDescriptor().getFd(), model.getStartOffset(), model.getDeclaredLength(),
                pieces.getParcelFileDescriptor().getFd(), pieces.getStartOffset(), pieces.getDeclaredLength());
        if (handle == 0) throw new IllegalStateException("EMBEDDING_LOAD_FAILED");
    }

    private static MessageDigest sha() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }
    private static boolean matches(MessageDigest digest, boolean model) {
        String expected = model ? MODEL_SHA : PIECES_SHA;
        byte[] hash = digest.digest();
        for (int i = 0; i < hash.length; i++)
            if ((hash[i] & 255) != Integer.parseInt(expected.substring(2*i, 2*i+2), 16)) return false;
        return true;
    }
    // JNI passes an immutable mapping, not a Java copy of the 118 MB graph.
    private static void verify(ByteBuffer bytes, boolean model) throws InterruptedException {
        if (bytes.remaining() != (model ? MODEL_BYTES : PIECES_BYTES)) throw new IllegalStateException("EMBEDDING_MODEL_INVALID");
        MessageDigest digest = sha();
        ByteBuffer window = bytes.asReadOnlyBuffer();
        int end = window.limit();
        while (window.position() < end) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedException("EMBEDDING_CANCELLED");
            window.limit(Math.min(end, window.position() + 65536));
            digest.update(window);
        }
        if (!matches(digest, model)) throw new IllegalStateException("EMBEDDING_MODEL_CHECKSUM");
    }
    // Legacy files are mutable: read bounded chunks, never mmap them (a truncate would SIGBUS).
    private static boolean verifyLegacy(int fd, boolean model) {
        try (InputStream stream = new ParcelFileDescriptor.AutoCloseInputStream(ParcelFileDescriptor.fromFd(fd))) {
            long left = model ? MODEL_BYTES : PIECES_BYTES;
            MessageDigest digest = sha();
            byte[] block = new byte[65536];
            while (left > 0) {
                if (Thread.currentThread().isInterrupted()) return false;
                int n = stream.read(block, 0, (int)Math.min(block.length, left));
                if (n <= 0) return false;
                digest.update(block, 0, n);
                left -= n;
            }
            return stream.read() == -1 && matches(digest, model);
        } catch (IOException failure) { return false; }
    }
    void reclaimVerifiedLegacy(String privateNoBackupRoot) {
        if (handle != 0) nativeReclaim(privateNoBackupRoot.getBytes(StandardCharsets.UTF_8));
    }
    public float[] embed(String prefixedText) {
        if (handle == 0) throw new IllegalStateException("EMBEDDING_NOT_READY");
        return nativeEmbed(handle, prefixedText.getBytes(StandardCharsets.UTF_8));
    }
    /** Used by the model equivalence fixture; never exposed by the product bridge. */
    public int[] tokens(String prefixedText) {
        if (handle == 0) throw new IllegalStateException("EMBEDDING_NOT_READY");
        return nativeTokens(handle, prefixedText.getBytes(StandardCharsets.UTF_8));
    }
    @Override public void close() {
        if (handle != 0) { nativeClose(handle); handle = 0; }
    }
    private static native long nativeLoad(int modelFd, long modelOffset, long modelSize, int piecesFd, long piecesOffset, long piecesSize);
    private static native void nativeReclaim(byte[] root);
    private static native float[] nativeEmbed(long handle, byte[] prefixedText);
    private static native int[] nativeTokens(long handle, byte[] prefixedText);
    private static native void nativeClose(long handle);
}
