package io.droyagent.app;

import java.nio.file.Paths;

public final class RestorePackageLinks {
    public static void main(String[] args) throws Exception {
        if (RuntimePackageLinks.restore(Paths.get(args[0])) != 0)
            throw new AssertionError("Expected symlinks in the host fixture");
    }
}
