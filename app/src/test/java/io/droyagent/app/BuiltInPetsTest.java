package io.droyagent.app;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
import static org.junit.Assert.*;

public class BuiltInPetsTest {
    private Path assets() {
        Path root = Path.of("src/main/assets/pet");
        return Files.isDirectory(root) ? root : Path.of("app/src/main/assets/pet");
    }

    @Test public void retiredArtworkIsNotShipped() {
        assertFalse(Files.exists(Path.of("src/main/assets/pet")));
        assertFalse(Files.exists(Path.of("app/src/main/assets/pet")));
        assertFalse(PetOverlay.enabled(null));
        assertEquals("off", PetOverlay.displayMode(null, false));
        assertEquals("Droy", PetOverlay.name(null));
        assertFalse(PetOverlay.notify(null, "t", "id", "notice"));
    }

    @Test public void retiredCatalogIsEmptyWithoutOpeningAssets() {
        assertEquals(0, BuiltInPets.catalog(null).length());
    }

    @Test public void unknownAndUntrustedIdsCannotBecomeAssetDirectories() {
        for (String id : new String[]{null, "", "default", "../default", "default/..", "marmot", "a00b0000-0000-4000-8000-000000000001"}) {
            assertFalse(BuiltInPets.contains(id)); assertNull(BuiltInPets.directory(id));
        }
    }
}
