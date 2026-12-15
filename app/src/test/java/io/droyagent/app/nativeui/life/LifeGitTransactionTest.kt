package io.droyagent.app.nativeui.life

import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest
import java.util.Base64

/** In-memory Git Data API fixture; no Android credentials, network or real repo. */
class LifeGitTransactionTest {
    private val a = "a".repeat(40)
    private val b = "b".repeat(40)
    private val c = "c".repeat(40)
    private val root = "d".repeat(40)
    private val task = "e".repeat(40)
    private val newRoot = "f".repeat(40)
    private val newTask = "1".repeat(40)
    private val memory = "2".repeat(40)
    private val unrelated = "3".repeat(40)
    private val laterRoot = "4".repeat(40)
    private val laterTask = "5".repeat(40)
    private val cfg = LifeGitConfig("fixture/example", 123, "synthetic-token")
    private fun sha(bytes: ByteArray): String {
        val md = MessageDigest.getInstance("SHA-1")
        md.update(("blob " + bytes.size + "\u0000").toByteArray(Charsets.UTF_8))
        return md.digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    }
    private fun doc(name: String) = JSONObject().put("sample", true).put("fixture", name)
    private fun entry(path: String, sha: String, mode: String = "100644", type: String = "blob") =
        JSONObject().put("path", path).put("mode", mode).put("type", type).put("sha", sha)
    private inner class Fixture {
        var head = a
        var patches = 0
        var failAfterPatch = false
        var corruptMemory = false
        var symbolicPlan = false
        var wrongIdentity = false
        var laterTaskChange = false
        val bytes = mutableMapOf<String, ByteArray>()
        val newEntries = linkedMapOf<String, JSONObject>()
        val reads = mutableListOf<String>()
        val first = doc("existing").toString().toByteArray().also { bytes[sha(it)] = it }
        val planSha = sha(first)
        val client = LifeGitClient { config, path, method, body -> request(config, path, method, body) }
        private fun taskOld() = listOf(entry("plan.json", planSha, if (symbolicPlan) "120000" else "100644"),
            entry("README.md", unrelated))
        private fun rootEntries(taskSha: String, changed: Boolean = false) =
            listOf(entry("Task", taskSha, "040000", "tree"),
                entry("Memory", if (changed) unrelated else memory, "040000", "tree"), entry("README.md", unrelated))
        private fun treeJson(id: String, items: List<JSONObject>) = JSONObject().put("sha", id)
            .put("truncated", false).put("tree", JSONArray(items))
        private fun commit(id: String, tree: String) = JSONObject().put("sha", id).put("tree", JSONObject().put("sha", tree))
            .put("parents", JSONArray().put(JSONObject().put("sha", a)))
        private fun reference() = JSONObject().put("ref", "refs/heads/main")
            .put("object", JSONObject().put("type", "commit").put("sha", head))
        private fun request(config: LifeGitConfig, path: String, method: String, body: JSONObject?): JSONObject {
            assertEquals(cfg.id, config.id)
            if (path == "") return JSONObject().put("private", true).put("visibility", "private")
                .put("id", if (wrongIdentity) 999 else cfg.id).put("full_name", cfg.repo).put("default_branch", "main")
            if (path == "/git/ref/heads/main") return reference()
            if (path == "/git/commits/$a") return commit(a, root)
            if (path == "/git/commits/$b") return commit(b, newRoot)
            if (path == "/git/commits/$c") return commit(c, laterRoot)
            if (path == "/git/trees/$root") return treeJson(root, rootEntries(task))
            if (path == "/git/trees/$task") return treeJson(task, taskOld())
            if (path == "/git/trees/$newRoot") return treeJson(newRoot, rootEntries(newTask, corruptMemory))
            if (path == "/git/trees/$newTask") return treeJson(newTask, newEntries.values.toList())
            if (path == "/git/trees/$laterRoot") return treeJson(laterRoot, rootEntries(if (laterTaskChange) laterTask else newTask))
            if (path == "/git/trees/$laterTask") return treeJson(laterTask, newEntries.values.map {
                if (it.getString("path") == "plan.json") entry("plan.json", unrelated) else it
            })
            if (path.startsWith("/contents/Task/")) {
                reads.add(path)
                val file = path.substringAfter("/contents/Task/").substringBefore('?')
                val ref = path.substringAfter("?ref=")
                assertTrue(ref == a || ref == b)
                val row = (if (ref == a) taskOld() else newEntries.values.toList()).find { it.getString("path") == file }
                    ?: throw LifeSyncException("LIFE_GIT_MISSING")
                val id = row.getString("sha")
                val data = bytes.getValue(id)
                return JSONObject().put("type", "file").put("encoding", "base64").put("sha", id)
                    .put("size", data.size).put("content", Base64.getEncoder().encodeToString(data))
            }
            if (path.startsWith("/git/blobs/") && method == "GET") {
                val id = path.substringAfter("/git/blobs/")
                val data = bytes.getValue(id)
                return JSONObject().put("sha", id).put("size", data.size).put("encoding", "base64")
                    .put("content", Base64.getEncoder().encodeToString(data))
            }
            if (path == "/git/blobs" && method == "POST") {
                val data = Base64.getDecoder().decode(body!!.getString("content"))
                val id = sha(data); bytes[id] = data
                return JSONObject().put("sha", id)
            }
            if (path == "/git/trees" && method == "POST") {
                assertEquals(root, body!!.getString("base_tree"))
                for (row in taskOld()) newEntries[row.getString("path")] = row
                val rows = body.getJSONArray("tree")
                for (i in 0 until rows.length()) {
                    val row = rows.getJSONObject(i); assertTrue(row.getString("path").startsWith("Task/"))
                    val file = row.getString("path").substringAfter('/')
                    newEntries[file] = entry(file, row.getString("sha"))
                }
                return JSONObject().put("sha", newRoot)
            }
            if (path == "/git/commits" && method == "POST") {
                assertEquals(newRoot, body!!.getString("tree"));assertEquals(a, body.getJSONArray("parents").getString(0))
                return commit(b, newRoot)
            }
            if (path == "/git/refs/heads/main" && method == "PATCH") {
                assertFalse(body!!.getBoolean("force"));assertEquals(a, head);assertEquals(b, body.getString("sha"))
                patches++;head = b
                if (failAfterPatch) throw LifeSyncException("LIFE_GIT_UNCONFIRMED")
                return reference()
            }
            if (path.startsWith("/compare/$b...$c")) return JSONObject().put("status", "ahead")
                .put("merge_base_commit", JSONObject().put("sha", b))
            error("Unexpected fixture request: $method $path")
        }
    }
    private fun writes() = JSONObject().put("plan", doc("new")).put("requirements", doc("req"))
        .put("feedback", doc("feedback")).put("ledger", doc("ledger"))
    private suspend fun expectCode(code: String, operation: suspend () -> Unit) {
        try { operation(); fail("Expected " + code) }
        catch (e: LifeSyncException) { assertEquals(code, e.code) }
    }
    @Test fun fourDocumentsOneNonForcedRefAndUnrelatedFilesPreserved() = runBlocking {
        val f = Fixture()
        val preview = f.client.snapshot(cfg, true)
        assertEquals(a, preview.head);assertEquals(0, f.patches)
        assertNull(preview.files[LifeFile.SAMPLE_LEDGER])
        assertTrue(f.reads.all { it.endsWith(a) })
        val prepared = f.client.prepareCommit(cfg, preview, writes())
        assertEquals(0, f.patches);assertEquals(5, f.newEntries.size)
        assertTrue("ledger-sample.json" in f.newEntries);assertFalse("ledger.json" in f.newEntries)
        val proof = f.client.publish(cfg, prepared)
        assertEquals(b, proof.head);assertFalse(proof.remoteChanged);assertEquals(1, f.patches)
        assertEquals(unrelated, f.newEntries.getValue("README.md").getString("sha"))
    }
    @Test fun noOpAndConcurrentHeadNeverPatch() = runBlocking {
        val f = Fixture();val preview = f.client.snapshot(cfg, true)
        val noop = f.client.prepareCommit(cfg, preview, JSONObject())
        assertEquals(a, noop.target);assertEquals(a, f.client.publish(cfg, noop).head)
        assertEquals(0, f.patches)
        val prepared = f.client.prepareCommit(cfg, preview, writes())
        f.head = c
        expectCode("LIFE_GIT_CONFLICT") { f.client.publish(cfg, prepared) }
        assertEquals(0, f.patches)
    }
    @Test fun interruptedPatchCanBeProvenWithoutReplayingAndLaterTaskChangesArePartial() = runBlocking {
        val f = Fixture();val snapshot = f.client.snapshot(cfg, true)
        val prepared = f.client.prepareCommit(cfg, snapshot, writes())
        f.failAfterPatch = true
        expectCode("LIFE_GIT_UNCONFIRMED") { f.client.publish(cfg, prepared) }
        assertEquals(1, f.patches)
        assertEquals(b, f.client.verifiedReachableHead(cfg, b)!!.head)
        f.head = c
        assertFalse(f.client.verifiedReachableHead(cfg, b)!!.remoteChanged)
        f.laterTaskChange = true
        assertTrue(f.client.verifiedReachableHead(cfg, b)!!.remoteChanged)
        assertEquals(1, f.patches)
    }
    @Test fun symlinkWrongIdentityUnexpectedPathAndUnrelatedTreeChangeRejected() = runBlocking {
        val f = Fixture();f.symbolicPlan = true
        expectCode("LIFE_GIT_PATH") { f.client.snapshot(cfg, true) }
        f.symbolicPlan = false;f.wrongIdentity = true
        expectCode("LIFE_GIT_PRIVATE") { f.client.snapshot(cfg, true) }
        f.wrongIdentity = false;val snapshot = f.client.snapshot(cfg, true)
        expectCode("LIFE_GIT_PATH") { f.client.prepareCommit(cfg, snapshot, JSONObject().put("Memory", doc("bad"))) }
        f.corruptMemory = true
        expectCode("LIFE_GIT_UNCONFIRMED") { f.client.prepareCommit(cfg, snapshot, writes()) }
        assertEquals(0, f.patches)
    }
}
