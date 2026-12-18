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
}
