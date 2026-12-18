package io.droyagent.app;

import android.content.Context;
import java.io.*;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.concurrent.TimeUnit;

/** One OS lock for service lifetime and every non-service runtime replacement.
 * Cleanup runs only at a cold pre-launch boundary, even on a cache hit. */
final class RuntimeMaintenance {
    private RuntimeMaintenance() { }
    static final class Lease implements AutoCloseable {
        private static boolean localOwner;
        private boolean closed;
        private final FileChannel channel;
        private final FileLock held;
        Lease(Path files) throws IOException {
            if (!Files.isDirectory(files, LinkOption.NOFOLLOW_LINKS)) throw new IOException("Unsafe files root");
            synchronized (Lease.class) {
                // Do not even open a second fd: on POSIX, closing it can drop
                // process-associated locks obtained via another channel.
                if(localOwner) throw new IOException("Runtime maintenance busy");
                localOwner=true;
            }
            FileChannel opened=null;
            try {
            opened = FileChannel.open(files.resolve(".runtime-maintenance.lock"), StandardOpenOption.WRITE,
                StandardOpenOption.CREATE, LinkOption.NOFOLLOW_LINKS);
                channel=opened;
                held = channel.tryLock();
                if (held == null) throw new IOException("Runtime maintenance busy");
            } catch (IOException | RuntimeException error) {
                try { if(opened!=null) opened.close(); }
                finally { synchronized(Lease.class) { localOwner=false; } }
                if (error instanceof OverlappingFileLockException) throw new IOException("Runtime maintenance busy",error);
                throw error;
            }
        }
        @Override public void close() throws IOException {
            synchronized(Lease.class) {
                if(closed) return; closed=true;
                try { held.release(); } finally {
                    try { channel.close(); } finally { localOwner=false; }
                }
            }
        }
    }
    static Lease acquire(Context context) throws IOException { return new Lease(context.getFilesDir().toPath()); }
    static boolean exists(Path path) { return Files.exists(path, LinkOption.NOFOLLOW_LINKS); }
    static boolean marker(Path path) { return Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS); }
    static final int QUIET = 0, BUSY = 73, NOT_SAFE = 74, PROC_HIDDEN = 75;
    private static final String INSTALL_MARKER = ".installed-sha256";
    private static final String STAGING_MARKER = ".droy-runtime-staging-v1";
    private static final byte[] STAGING_PROOF = "droy-runtime-staging-v1".getBytes(StandardCharsets.US_ASCII);
    private static Path ready(Path files, String hash) { return files.resolve(".runtime-ready-" + hash); }
    static void healthy(Context context, RuntimeRelease release) {
        try { Files.createFile(ready(context.getFilesDir().toPath(),release.sha256)); }
        catch (IOException ignored) { /* No durable proof: retain rollback copy. */ }
    }
    static void invalidateHealth(Context context, RuntimeRelease release) throws IOException {
        Path stamp=ready(context.getFilesDir().toPath(),release.sha256);
        if(exists(stamp) && (!marker(stamp) || Files.size(stamp)!=0)) throw new IOException("Unknown health marker");
        Files.deleteIfExists(stamp);
    }
    static String installedHash(Path files) throws IOException {
        Path current=files.resolve("runtime"), stamp=current.resolve(INSTALL_MARKER);
        if(!Files.isDirectory(current,LinkOption.NOFOLLOW_LINKS) || !marker(stamp)) return null;
        byte[] bytes=new byte[64];
        try (InputStream in=Files.newInputStream(stamp,LinkOption.NOFOLLOW_LINKS)) {
            for(int at=0;at<bytes.length;) {
                int count=in.read(bytes,at,bytes.length-at);
                if(count<=0) return null;
                at+=count;
            }
            if(in.read()!=-1) return null;
        }
        String hash=new String(bytes,StandardCharsets.US_ASCII);
        return hash.matches("[0-9a-f]{64}") ? hash : null;
    }
    static String healthyHash(Path files) throws IOException {
        String hash=installedHash(files);
        if(hash==null) return null;
        Path stamp=ready(files,hash);
        return marker(stamp) && Files.size(stamp)==0 ? hash : null;
    }
    // Restricted procfs is not evidence of a stale process. Under the held
    // lease allow only non-destructive moves into free slots. Cleanup has a
    // separate gate and retains old content if the listing is unavailable.
    static boolean permitsNonDestructiveSwap(int result) {
        return result==QUIET || result==PROC_HIDDEN;
    }

    // The helper is read directly from the signed APK, not from writable runtime/
    // or dsh-home. No working-directory module resolution or inherited Node flags.
    static int run(Context context, String mode, String healthyHash) throws Exception {
        String script;
        try (InputStream in=context.getAssets().open("retired-install.cjs"); ByteArrayOutputStream bytes=new ByteArrayOutputStream()) {
            RuntimeInstaller.copy(in,bytes);
            if(bytes.size()>64*1024) throw new IOException("Invalid maintenance helper");
            script=new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
        String lib=context.getApplicationInfo().nativeLibraryDir;
        ProcessBuilder builder=new ProcessBuilder(new File(lib,"libdroy_node.so").getPath(),"--input-type=commonjs","--eval",script,
            "--","--retired-maintenance",context.getFilesDir().getAbsolutePath(),mode,healthyHash==null?"":healthyHash);
        builder.directory(context.getCacheDir()).redirectOutput(new File("/dev/null")).redirectError(new File("/dev/null"));
        builder.environment().clear(); builder.environment().put("LD_LIBRARY_PATH",lib);
        Process process=builder.start();
        try {
            process.getOutputStream().close();
            if (!process.waitFor(300,TimeUnit.SECONDS)) throw new IOException("Runtime maintenance timed out");
            return process.exitValue();
        } finally {
            if (process.isAlive()) {
                process.destroyForcibly();
                // Do not admit a writer while this worker may still be mutating.
                boolean interrupted=false;
                while (true) try { process.waitFor(); break; }
                catch (InterruptedException wait) { interrupted=true; }
                if(interrupted) Thread.currentThread().interrupt();
            }
        }
    }
    static boolean targets(Context context, boolean ready) {
        Path f=context.getFilesDir().toPath();
        // Only check the top-level fixed names; never follow a user-controlled
        // audio-models ancestor to "check" a nested path from Java.
        return exists(f.resolve("audio-models")) || stale(f,ready);
    }
    static boolean stale(Path f,boolean ready) {
        return exists(f.resolve("runtime-staging")) || exists(f.resolve("runtime-staging.h5")) ||
            ready && (exists(f.resolve("runtime-previous")) || exists(f.resolve("runtime-previous.h5")));
    }
    static void cleanup(Context context, RuntimeRelease release) throws Exception {
        Path files=context.getFilesDir().toPath();
        // A previous release can be healthy even if its SHA differs from
        // the ZIP embedded in this APK (e.g. H6 starting over healthy H5).
        String hash;
        try { hash=healthyHash(files); }
        catch(IOException unreadable) { hash=null; }
        boolean ready=hash!=null;
        Path done=files.resolve(".retired-maintenance-"+release.sha256);
        if((!stale(files,ready) && marker(done)) || !targets(context,ready)) return;
        // A stale slot is important to this install; never defer its retry
        // because an unrelated audio bucket was rejected on an earlier run.
        int result;
        try { result=run(context,ready?"healthy":"staging",hash); }
        catch(InterruptedIOException cancelled) { throw cancelled; }
        catch(IOException unavailable) { return; } // Optional recovery must not block a healthy cache hit.
        if(result==QUIET && !marker(done)) {
            try { Files.createFile(done); } catch(IOException ignored) { /* Cleanup is already complete. */ }
        }
    }
    private static File createStage(Path slot) throws IOException {
        Files.createDirectory(slot);
        // Written before extracting any entries. An incomplete extraction may
        // then be reclaimed without guessing the contents of an unknown tree.
        writeMarker(slot.resolve(STAGING_MARKER),STAGING_PROOF);
        return slot.toFile();
    }
    static File stage(Path files,String preferred) throws IOException {
        if(!"runtime-staging".equals(preferred)) throw new IOException("Invalid staging slot");
        Path slot=files.resolve(preferred);
        // An occupied fixed name (even a dangling symlink) is never reused.
        if(exists(slot)) slot=files.resolve(preferred+".h5");
        return createStage(slot);
    }
    static void sealStage(Path staging, String hash) throws IOException {
        if(!hash.matches("[0-9a-f]{64}")) throw new IOException("Invalid runtime archive checksum");
        // Never leave extracted content unmarked across interruption.
        writeMarker(staging.resolve(INSTALL_MARKER),hash.getBytes(StandardCharsets.US_ASCII));
        Files.delete(staging.resolve(STAGING_MARKER));
    }
    private static void writeMarker(Path marker, byte[] bytes) throws IOException {
        try(FileChannel out=FileChannel.open(marker,StandardOpenOption.CREATE_NEW,
                StandardOpenOption.WRITE,LinkOption.NOFOLLOW_LINKS)) {
            java.nio.ByteBuffer data=java.nio.ByteBuffer.wrap(bytes);
            while(data.hasRemaining()) out.write(data);
            out.force(true);
        }
    }
    static void moveIntoFreeSlot(Path from, Path to) throws IOException {
        // All app writers are serialized by Lease. Fail explicitly if an
        // existing slot was retained rather than allowing rename to replace it.
        if(exists(to)) throw new FileAlreadyExistsException(to.toString());
        Files.move(from,to,StandardCopyOption.ATOMIC_MOVE);
    }

    static File previous(Path files) throws IOException {
        Path candidate=files.resolve("runtime-previous");
        if(!exists(candidate)) return candidate.toFile();
        // No recursive deletion of an existing rollback or opaque user content.
        candidate=files.resolve("runtime-previous.h5");
        if(exists(candidate)) throw new IOException(NativeLocale.text(
            "两个回滚槽均受保护；请强行停止 Droy 后重开，勿清除数据",
            "Both rollback slots are protected. Force-stop Droy and reopen; do not clear data"));
        return candidate.toFile();
    }

    private static final String TRANSACTION=".runtime-swap-h5";
    // The two accepted names are literals, not paths supplied by a stored
    // document. An invalid or foreign journal pauses rather than overwrites.
    static String transaction(Path files) throws IOException {
        Path path=files.resolve(TRANSACTION);
        if(!exists(path)) return null;
        if(!marker(path) || Files.size(path)>32) throw new IOException("Invalid runtime swap journal");
        byte[] bytes=new byte[32];
        int n;
        try (InputStream in=Files.newInputStream(path, LinkOption.NOFOLLOW_LINKS)) {
            n=in.read(bytes);
            if(n<=0 || in.read()!=-1) throw new IOException("Invalid runtime swap journal");
        }
        String name=new String(bytes,0,n, StandardCharsets.US_ASCII);
        if(!name.equals("runtime-previous") && !name.equals("runtime-previous.h5"))
            throw new IOException("Invalid runtime swap slot");
        return name;
    }
    static void beginSwap(Path files,File previous) throws IOException {
        Path journal=files.resolve(TRANSACTION);
        Path staged=Files.createTempFile(files,".runtime-swap-", ".new");
        boolean moved=false;
        try {
            try(FileChannel out=FileChannel.open(staged, StandardOpenOption.WRITE, LinkOption.NOFOLLOW_LINKS)) {
                java.nio.ByteBuffer b=StandardCharsets.US_ASCII.encode(previous.getName());
                while(b.hasRemaining()) out.write(b);
                out.force(true);
            }
            Files.move(staged,journal, StandardCopyOption.ATOMIC_MOVE); moved=true;
        } finally { if(!moved) Files.deleteIfExists(staged); }
    }
    static void endSwap(Path files) throws IOException {
        Files.deleteIfExists(files.resolve(TRANSACTION));
    }
    static void recoverSwap(Path files) throws IOException {
        String name=transaction(files);
        if(name==null) return;
        Path old=files.resolve(name), current=files.resolve("runtime");
        if(!exists(current) && exists(old)) {
            if(!Files.isDirectory(old, LinkOption.NOFOLLOW_LINKS)) throw new IOException("Unsafe rollback slot");
            moveIntoFreeSlot(old,current);
        }
        endSwap(files);
    }
}
