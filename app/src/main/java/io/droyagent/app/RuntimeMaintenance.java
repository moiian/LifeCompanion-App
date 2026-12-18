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
    private static Path ready(Context context, RuntimeRelease release) {
        return context.getFilesDir().toPath().resolve(".runtime-ready-" + release.sha256);
    }
    static void healthy(Context context, RuntimeRelease release) {
        try { Files.createFile(ready(context,release)); }
        catch (IOException ignored) { /* No durable proof: retain rollback copy. */ }
    }
    static void invalidateHealth(Context context, RuntimeRelease release) throws IOException {
        Path stamp=ready(context,release);
        if(exists(stamp) && (!marker(stamp) || Files.size(stamp)!=0)) throw new IOException("Unknown health marker");
        Files.deleteIfExists(stamp);
    }
    static boolean healthyBefore(Context context, RuntimeRelease release) { return marker(ready(context,release)); }

    // The helper is read directly from the signed APK, not from writable runtime/
    // or dsh-home. No working-directory module resolution or inherited Node flags.
    static int run(Context context, String mode, boolean inventory) throws Exception {
        String script;
        try (InputStream in=context.getAssets().open("retired-install.cjs"); ByteArrayOutputStream bytes=new ByteArrayOutputStream()) {
            RuntimeInstaller.copy(in,bytes);
            if(bytes.size()>64*1024) throw new IOException("Invalid maintenance helper");
            script=new String(bytes.toByteArray(), StandardCharsets.UTF_8);
        }
        String lib=context.getApplicationInfo().nativeLibraryDir;
        ProcessBuilder builder=new ProcessBuilder(new File(lib,"libdroy_node.so").getPath(),"--input-type=commonjs","--eval",script,
            "--","--retired-maintenance",context.getFilesDir().getAbsolutePath(),mode);
        builder.directory(context.getCacheDir()).redirectOutput(new File("/dev/null")).redirectError(new File("/dev/null"));
        builder.environment().clear(); builder.environment().put("LD_LIBRARY_PATH",lib);
        Process process=builder.start();
        try {
            try (OutputStream out=process.getOutputStream()) {
                if (inventory) try (InputStream in=context.getAssets().open("retired-runtime-v9.gz")) { RuntimeInstaller.copy(in,out); }
            }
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
    static void cleanup(Context context, RuntimeRelease release, boolean validCurrent) throws Exception {
        Path files=context.getFilesDir().toPath();
        boolean ready=validCurrent && healthyBefore(context,release);
        Path done=files.resolve(".retired-maintenance-"+release.sha256);
        boolean stale = stale(files,ready);
        // Never infer a ready/healthy release from a cleanup stamp.
        if((!stale && marker(done)) || !targets(context,ready)) return;
        Path retry=files.resolve(".retired-retry-"+(ready?"healthy-":"models-")+release.sha256);
        final long now=System.currentTimeMillis(), day=TimeUnit.DAYS.toMillis(1);
        if(marker(retry)) {
            long last=Files.getLastModifiedTime(retry,LinkOption.NOFOLLOW_LINKS).toMillis();
            if(now>=last && now-last<day) return;
        }
        int result;
        try { result=run(context,ready?"healthy":"models",stale); }
        catch(InterruptedIOException cancelled) { throw cancelled; }
        catch(IOException unavailable) { return; } // Optional recovery must not block a healthy cache hit.
        if(result==74) {
            // Unknown content is retained. Do not rehash a large foreign
            // rollback on every engine restart. Interrupted workers have no
            // completion stamp and can be retried immediately.
            try { Files.createFile(retry); } catch(FileAlreadyExistsException ignored) { }
            if(marker(retry) && Files.size(retry)==0)
                Files.getFileAttributeView(retry,java.nio.file.attribute.BasicFileAttributeView.class,LinkOption.NOFOLLOW_LINKS)
                    .setTimes(java.nio.file.attribute.FileTime.fromMillis(now),null,null);
        }
        if(result==0 && !marker(done)) {
            try { Files.createFile(done); } catch(FileAlreadyExistsException ignored) { }
        }
        // A modified file, unknown folder, active/orphan host or unreadable proc
        // entry only defers recovery. Do not fail normal read-only cache hits.
    }
    static File stage(Path files,String preferred) throws IOException {
        if(!"runtime-staging".equals(preferred)) throw new IOException("Invalid staging slot");
        Path slot=files.resolve(preferred);
        try { return Files.createDirectory(slot).toFile(); }
        catch(FileAlreadyExistsException retained) {
            // Never displace a bucket of unknown origin. A fresh unpublished slot
            // keeps a signed update possible without changing that old object.
            return Files.createDirectory(files.resolve(preferred+".h5")).toFile();
        }
    }
    static File previous(Path files) throws IOException {
        Path candidate=files.resolve("runtime-previous");
        if(!exists(candidate)) return candidate.toFile();
        // No recursive deletion of an existing rollback or opaque user content.
        candidate=files.resolve("runtime-previous.h5");
        if(exists(candidate)) throw new IOException("Both rollback slots are retained");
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
            Files.move(old,current, StandardCopyOption.ATOMIC_MOVE);
        }
        endSwap(files);
    }
}
