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
    private inner class Fixture(planDocument: JSONObject = doc("existing")) {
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
        val first = planDocument.toString().toByteArray().also { bytes[sha(it)] = it }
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
    @Test fun advancedRestoreRequiresAPlanButMissingRemoteSampleKeyDoesNotThrow() = runBlocking {
        for (view in listOf(JSONObject(),JSONObject().put("plan",JSONObject.NULL))) {
            try { requireLocalPlanForLedgerRestore(view);fail("No local plan") }
            catch (e:LifeSyncException) {
                assertEquals("LIFE_RESTORE_PLAN_REQUIRED",e.code)
                assertEquals(io.droyagent.app.R.string.life_restore_plan_required,lifeErrorResource(e))
            }
        }
        val plan=JSONObject().put("sample",false)
        assertSame(plan,requireLocalPlanForLedgerRestore(JSONObject().put("plan",plan)))
        val f=Fixture(JSONObject().put("fixture","missing sample flag"))
        assertFalse(f.client.snapshot(cfg,null).sample)
        assertEquals(0,f.patches)
    }

    @Test fun explicitXpResetFlagIsOptInAndNotStoredInTheTask() = runBlocking {
        val sent=mutableListOf<JSONObject>()
        val client=NativeLifeClient { path,method,body ->
            assertEquals("/droy/native/life/edit-task",path);assertEquals("POST",method)
            sent+=body!!
            JSONObject().put("ok",true).put("result",JSONObject())
        }
        val task=JSONObject().put("id","test-task").put("points",3)
        client.editTask(task,2);client.editTask(task,2,resetXp=true)
        assertFalse(sent[0].has("resetXp"))
        assertTrue(sent[1].getBoolean("resetXp"))
        assertFalse(sent[1].getJSONObject("task").has("xp"))
        assertFalse(task.has("resetXp"))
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

    private fun previewResult(action:String,ready:Boolean,reason:String?=null):JSONObject {
        val ledger=JSONObject().put("action",action)
        reason?.let{ledger.put("reason",it)}
        return JSONObject().put("ready",ready).put("items",JSONObject().put("ledger",ledger))
    }
    private fun totals()=JSONObject().apply {
        listOf("balance","xp","check_ins","redemptions","refunds","wishes","achievement_weeks","achievement_months",
            "achievement_badges","achievement_gifts").forEachIndexed { n, key -> put(key, n+3) }
    }
    @Test fun restoreReviewCountsOnlyThenConfirmWithNoGitWriteOrFeedback()=runBlocking {
        val source=previewResult("restore",true).put("requires_restore",true)
            .put("restore_summary",totals().put("wishTitle","UNREVEALED_FIXTURE"))
            .put("writes",JSONObject().put("ledger","PRIVATE_BACKUP_FIXTURE"))
            .put("upload_documents",JSONObject().put("ledger",JSONObject()
                .put("events",JSONArray().put("RAW_EVENT_FIXTURE")).put("achievements","SECRET_SLOT_FIXTURE")))
        val safe=LifeSyncDisplay.preview(source)
        for(secret in listOf("UNREVEALED","PRIVATE_BACKUP","RAW_EVENT","SECRET_SLOT"))assertFalse(safe.toString().contains(secret))
        assertEquals(1L,safe.getJSONObject("upload_documents").getJSONObject("ledger").getLong("events"))
        assertTrue(LifeSyncDisplay.canConfirm(safe,emptyMap(),emptyMap(),false))
        val preview=LifeSyncPreview(cfg.repo,cfg.id,a,true,"bound-preview",safe)
        val paths=mutableListOf<String>();val f=Fixture()
        val local=NativeLifeClient { path, _, body ->
            val endpoint=path.substringAfterLast('/');paths+=endpoint
            assertEquals(cfg.id,body!!.getLong("repo_id"))
            val result=when(endpoint){
                "sync-prepare" -> JSONObject().put("writes",JSONObject())
                "sync-begin" -> {assertEquals(a,body.getString("target"));JSONObject()}
                "sync-finish" -> {assertEquals(a,body.getString("head"));assertFalse(body.getBoolean("remote_changed"))
                    JSONObject().put("status","success").put("restored",true).put("restore_summary",totals())}
                else -> throw AssertionError("Unexpected endpoint")
            }
            JSONObject().put("ok",true).put("result",result)
        }
        val outcome=commitLifePreview(local,f.client,cfg,preview)
        assertEquals(listOf("sync-prepare","sync-begin","sync-finish"),paths)
        assertEquals(0,f.patches);assertEquals(a,f.head);assertTrue(LifeSyncDisplay.restored(outcome))
    }
    @Test fun divergenceRequiresExplicitChoiceAndFreshPreviewAndNeverCountsAsRestore()=runBlocking {
        val chosen=mapOf("ledger" to "keep_separate")
        for(reason in listOf("ledger_diverged","achievements_diverged")){
            val conflict=LifeSyncDisplay.preview(previewResult("conflict",false,reason)
                .put("ledger_choices",JSONArray().put("keep_separate")))
            assertTrue(LifeSyncDisplay.offersKeepSeparate(conflict))
            assertFalse(LifeSyncDisplay.canConfirm(conflict,emptyMap(),chosen,false))
            val approved=LifeSyncDisplay.preview(previewResult("keep_separate",true,reason)
                .put("ledger_choices",JSONArray().put("keep_separate")))
            assertFalse(LifeSyncDisplay.canConfirm(approved,emptyMap(),emptyMap(),false))
            assertFalse(LifeSyncDisplay.canConfirm(approved,chosen,emptyMap(),false))
            assertFalse(LifeSyncDisplay.canConfirm(approved,chosen,chosen,true))
            val preview=LifeSyncPreview(cfg.repo,cfg.id,a,true,"keep-preview",approved,chosen)
            assertTrue(preview.ready)
            val f=Fixture(); val calls=mutableListOf<String>()
            val local=NativeLifeClient {path,_,_->
                calls+=path.substringAfterLast('/')
                JSONObject().put("ok",true).put("result", when(calls.last()){
                    "sync-prepare"->JSONObject().put("writes",JSONObject())
                    "sync-begin"->JSONObject()
                    "sync-finish"->JSONObject().put("status","partial").put("reason","ledger_kept_separate")
                    else->throw AssertionError("Unexpected endpoint")
                })
            }
            val result=commitLifePreview(local,f.client,cfg,preview)
            assertEquals(listOf("sync-prepare","sync-begin","sync-finish"),calls)
            assertFalse(LifeSyncDisplay.successful(result)); assertFalse(LifeSyncDisplay.restored(result)); assertEquals(0,f.patches)
        }
    }
    @Test fun legacyIncompleteUnknownAndStaleCannotConfirm()=runBlocking {
        for(action in listOf("restore_required","restore","unknown_action")){
            val safe=LifeSyncDisplay.preview(previewResult(action,true).put("requires_restore",true))
            assertFalse(LifeSyncDisplay.canConfirm(safe,emptyMap(),emptyMap(),false))
        }
        assertFalse(LifeSyncDisplay.restored(JSONObject().put("status","partial").put("restored",true)))
        val f=Fixture();val p=LifeSyncPreview(cfg.repo,cfg.id,b,true,"stale",previewResult("unchanged",true))
        val local=NativeLifeClient { _,_,_->throw AssertionError("Must not cross to prepare or begin") }
        expectCode("LIFE_GIT_CONFLICT"){commitLifePreview(local,f.client,cfg,p)}
        expectCode("LIFE_GIT_CONFLICT"){commitLifePreview(local,f.client,cfg,p.copy(repositoryId=cfg.id+1))}
        assertEquals(0,f.patches)
    }
}
