package io.droyagent.app;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.*;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

/** Called only on a fresh, digest-verified staging tree before activation. */
final class RuntimePackageLinks {
    private RuntimePackageLinks() {}

    private static Path directory(Path path) throws IOException {
        if (!Files.isDirectory(path, NOFOLLOW_LINKS)) throw new IOException("Invalid runtime package directory");
        return path;
    }

    static int restore(Path staging) throws IOException {
        Path root = directory(staging.toAbsolutePath().normalize());
        Path manifest = root.resolve("zod-links-v1.txt");
        if (!Files.isRegularFile(manifest, NOFOLLOW_LINKS) || Files.size(manifest) > 8192)
            throw new IOException("Missing or invalid runtime package-link manifest");
        List<String> owners = Files.readAllLines(manifest, StandardCharsets.US_ASCII);
        if (owners.size() < 2 || owners.size() > 50 || new HashSet<>(owners).size() != owners.size())
            throw new IOException("Invalid package-link count");
        Path scope = directory(directory(root.resolve("node_modules")).resolve("@deepseek-ai"));
        ArrayList<Path> paths = new ArrayList<>();
        for (String owner : owners) {
            if (!owner.matches("dsh-[a-z0-9-]{1,100}")) throw new IOException("Invalid package-link owner");
            Path parent = directory(scope.resolve(owner)).resolve("node_modules");
            if (!Files.exists(parent, NOFOLLOW_LINKS)) Files.createDirectory(parent); // zip omits empty directories
            paths.add(directory(parent).resolve("zod"));
        }
        Path source = directory(paths.get(0));
        if (!Files.isRegularFile(source.resolve("package.json"), NOFOLLOW_LINKS)) throw new IOException("Invalid package anchor");
        int copied = 0;
        for (int i = 1; i < paths.size(); i++) {
            Path dest = paths.get(i);
            if (Files.exists(dest, NOFOLLOW_LINKS)) throw new IOException("Runtime package link would replace a file");
            Path relative = dest.getParent().relativize(source);
            if (relative.isAbsolute() || !dest.getParent().resolve(relative).normalize().equals(source))
                throw new IOException("Invalid relative package link");
            try {
                Files.createSymbolicLink(dest, relative);
            } catch (FileAlreadyExistsException conflict) {
                throw conflict;
            } catch (IOException | UnsupportedOperationException unavailable) {
                // Files.createDirectory below is exclusive. Never copy over an existing path.
                Files.walkFileTree(source, new SimpleFileVisitor<Path>() {
                    @Override public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) throws IOException {
                        Files.createDirectory(dest.resolve(source.relativize(dir))); return FileVisitResult.CONTINUE;
                    }
                    @Override public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                        if (!attrs.isRegularFile()) throw new IOException("Invalid package fallback payload");
                        Files.copy(file, dest.resolve(source.relativize(file)), NOFOLLOW_LINKS);
                        return FileVisitResult.CONTINUE;
                    }
                });
                copied++;
            }
        }
        return copied;
    }
}
