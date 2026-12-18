package io.droyagent.app;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Comparator;
import java.util.concurrent.TimeUnit;
import org.junit.*;
import static org.junit.Assert.*;

public class RuntimeMaintenanceTest {
    private Path files;
    @Before public void setup() throws IOException { files=Files.createTempDirectory("retired-fixture-"); }
    @After public void teardown() throws IOException {
        try (java.util.stream.Stream<Path> paths=Files.walk(files)) {
            for (Path p:(Iterable<Path>)paths.sorted(Comparator.reverseOrder())::iterator) Files.delete(p);
        }
    }
    public static final class Child {
        public static void main(String[] args) throws Exception {
            try (RuntimeMaintenance.Lease l=new RuntimeMaintenance.Lease(Paths.get(args[0]))) { System.exit(0); }
            catch (IOException busy) { System.exit(73); }
        }
    }
    private static String classesOf(Class<?> c) throws Exception {
        return Paths.get(c.getProtectionDomain().getCodeSource().getLocation().toURI()).toString();
    }
    private int tryOtherProcess() throws Exception {
        // Gradle TestWorker isolates app/test classes in its own classloader;
        // java.class.path there may contain only gradle-worker.jar.
        String cp=classesOf(Child.class)+File.pathSeparator+classesOf(RuntimeMaintenance.Lease.class);
        Process p=new ProcessBuilder(Paths.get(System.getProperty("java.home"),"bin","java").toString(),
            "-cp",cp,Child.class.getName(),files.toString()).start();
        assertTrue(p.waitFor(10,TimeUnit.SECONDS));return p.exitValue();
    }
    @Test public void crossProcessLeaseRefusesWriterUntilReleased() throws Exception {
        try(RuntimeMaintenance.Lease first=new RuntimeMaintenance.Lease(files)) {
            assertThrows(IOException.class,()->new RuntimeMaintenance.Lease(files));
            assertEquals(73,tryOtherProcess());
        }
        assertEquals(0,tryOtherProcess());
    }
    @Test public void recoverPrimaryAndBackupAfterEachRename() throws Exception {
        for(String name:new String[]{"runtime-previous","runtime-previous.h5"}) {
            Path old=files.resolve(name),cur=files.resolve("runtime");
            if(!Files.exists(cur)) Files.createDirectory(cur);
            RuntimeMaintenance.beginSwap(files,old.toFile()); RuntimeMaintenance.recoverSwap(files);
            assertTrue(Files.exists(cur)); assertFalse(Files.exists(old)); // before first rename
            RuntimeMaintenance.beginSwap(files,old.toFile()); Files.move(cur,old); RuntimeMaintenance.recoverSwap(files);
            assertTrue(Files.exists(cur)); assertFalse(Files.exists(old)); // between renames
            RuntimeMaintenance.beginSwap(files,old.toFile());Files.move(cur,old);Files.createDirectory(cur);
            RuntimeMaintenance.recoverSwap(files);assertTrue(Files.exists(cur)); assertTrue(Files.exists(old));
            Files.delete(old);
        }
    }
    @Test public void ambiguousSlotsAndForeignJournalsAreNeverChanged() throws Exception {
        Path asset=files.resolve("dsh-home"); Files.createDirectory(asset);
        Files.write(asset.resolve("keep"),"safe".getBytes(StandardCharsets.UTF_8));
        for(String name:new String[]{"runtime-staging","runtime-previous"}) Files.createSymbolicLink(files.resolve(name),asset);
        assertEquals("runtime-staging.h5",RuntimeMaintenance.stage(files,"runtime-staging").getName());
        assertEquals("runtime-previous.h5",RuntimeMaintenance.previous(files).getName());
        Files.createDirectory(files.resolve("runtime-previous.h5"));
        assertThrows(IOException.class,()->RuntimeMaintenance.previous(files));
        Path journal=files.resolve(".runtime-swap-h5");Files.createSymbolicLink(journal,asset.resolve("keep"));
        assertThrows(IOException.class,()->RuntimeMaintenance.recoverSwap(files));assertTrue(Files.isSymbolicLink(journal));
        Files.delete(journal);Files.write(journal,"../dsh-home".getBytes(StandardCharsets.UTF_8));
        assertThrows(IOException.class,()->RuntimeMaintenance.recoverSwap(files));
        assertEquals("safe",new String(Files.readAllBytes(asset.resolve("keep")),StandardCharsets.UTF_8));
    }
    @Test public void hiddenProcPermitsPreservationOnlyAndNeverOverwrites() throws Exception {
        assertTrue(RuntimeMaintenance.permitsNonDestructiveSwap(RuntimeMaintenance.QUIET));
        assertTrue(RuntimeMaintenance.permitsNonDestructiveSwap(RuntimeMaintenance.PROC_HIDDEN));
        assertFalse(RuntimeMaintenance.permitsNonDestructiveSwap(RuntimeMaintenance.BUSY));
        assertFalse(RuntimeMaintenance.permitsNonDestructiveSwap(RuntimeMaintenance.NOT_SAFE));
        Path from=Files.createDirectory(files.resolve("runtime")), occupied=Files.createDirectory(files.resolve("runtime-previous"));
        Files.write(occupied.resolve("keep"),new byte[]{44});
        assertThrows(FileAlreadyExistsException.class,()->RuntimeMaintenance.moveIntoFreeSlot(from,occupied));
        RuntimeMaintenance.moveIntoFreeSlot(from,RuntimeMaintenance.previous(files).toPath());
        assertFalse(Files.exists(from)); assertArrayEquals(new byte[]{44},Files.readAllBytes(occupied.resolve("keep")));
    }
    @Test public void stageIsOwnedBeforeUnzipAndSealedBeforeItsOwnerProofGoesAway() throws Exception {
        String hash="53e0eb32ac79b8c022952c9d0d34b2491b81ad836bc7a51f5c9df3a1f5b3d425";
        Path stage=RuntimeMaintenance.stage(files,"runtime-staging").toPath();
        Path owner=stage.resolve(".droy-runtime-staging-v1"), installed=stage.resolve(".installed-sha256");
        assertArrayEquals("droy-runtime-staging-v1".getBytes(StandardCharsets.US_ASCII),Files.readAllBytes(owner));
        assertThrows(IOException.class,()->RuntimeMaintenance.sealStage(stage,"not-a-digest"));
        assertTrue(Files.exists(owner)); assertFalse(Files.exists(installed));
        RuntimeMaintenance.sealStage(stage,hash);
        assertFalse(Files.exists(owner)); assertArrayEquals(hash.getBytes(StandardCharsets.US_ASCII),Files.readAllBytes(installed));
        RuntimeMaintenance.moveIntoFreeSlot(stage,files.resolve("runtime"));
        assertEquals(hash,RuntimeMaintenance.installedHash(files));
    }
    @Test public void onlyTheCurrentInstallsOwnHealthStampQualifies() throws Exception {
        Path runtime=Files.createDirectory(files.resolve("runtime")), installed=runtime.resolve(".installed-sha256");
        String old="5".repeat(64), current="6".repeat(64);
        Files.write(installed,current.getBytes(StandardCharsets.US_ASCII));
        Files.createFile(files.resolve(".runtime-ready-"+old));
        assertNull(RuntimeMaintenance.healthyHash(files));
        Path stamp=files.resolve(".runtime-ready-"+current);
        Files.createSymbolicLink(stamp,files.resolve(".runtime-ready-"+old));
        assertNull(RuntimeMaintenance.healthyHash(files));
        Files.delete(stamp); Files.write(stamp,new byte[]{1});
        assertNull(RuntimeMaintenance.healthyHash(files));
        Files.delete(stamp); Files.createFile(stamp);
        assertEquals(current,RuntimeMaintenance.healthyHash(files));
    }
}
