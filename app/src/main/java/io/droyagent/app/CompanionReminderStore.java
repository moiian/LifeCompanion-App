package io.droyagent.app;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Durable app-private store for explicit single-shot companion reminders.
 * Stored separately from companions.sqlite so persona snapshots never include
 * local alarm schedules, and offline alarm firing needs no Node process.
 */
final class CompanionReminderStore {
    static final long DEFAULT_LATE_GRACE_MS = 5L * 60L * 1000L;
    private static final int MAX_RECORDS = 500;
    private final File file;
    private final Map<String, JSONObject> records = new LinkedHashMap<>();

    CompanionReminderStore(File file) {
        this.file = file;
        load();
    }

    private synchronized void load() {
        records.clear();
        if (!file.isFile()) return;
        try {
            byte[] bytes = Files.readAllBytes(file.toPath());
            if (bytes.length == 0 || bytes.length > 2 * 1024 * 1024) return;
            JSONObject root = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
            if (root.optInt("version", 0) != 1) return;
            JSONArray items = root.optJSONArray("reminders");
            if (items == null) return;
            for (int i = 0; i < items.length(); i++) {
                JSONObject row = items.optJSONObject(i);
                if (row == null) continue;
                String id = row.optString("reminderId", "");
                if (isValidId(id)) records.put(id, row);
            }
        } catch (Exception ignored) {
            records.clear();
        }
    }

    private synchronized void persist() throws Exception {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IllegalStateException("REMINDER_STORAGE_DIR_FAILED");
        }
        pruneOldTerminalLocked();
        JSONArray items = new JSONArray();
        for (JSONObject row : records.values()) items.put(row);
        JSONObject root = new JSONObject().put("version", 1).put("reminders", items);
        File tmp = new File(parent, file.getName() + "." + UUID.randomUUID() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(root.toString().getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        } catch (Exception failure) {
            tmp.delete();
            throw failure;
        }
        try {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (Exception fallback) {
            Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private void pruneOldTerminalLocked() {
        if (records.size() <= MAX_RECORDS) return;
        List<JSONObject> terminal = new ArrayList<>();
        for (JSONObject row : records.values()) {
            String state = row.optString("state");
            if ("chat_reconciled".equals(state) || "cancelled".equals(state) || "blocked".equals(state) || "failed".equals(state)) {
                terminal.add(row);
            }
        }
        terminal.sort(Comparator.comparingLong(r -> r.optLong("dueAtUtc", 0L)));
        int remove = Math.min(terminal.size(), records.size() - MAX_RECORDS);
        for (int i = 0; i < remove; i++) {
            records.remove(terminal.get(i).optString("reminderId"));
        }
    }

    static boolean isValidId(String value) {
        return value != null && value.matches("[A-Za-z0-9_.:-]{1,160}");
    }

    synchronized JSONObject upsert(JSONObject input) throws Exception {
        String reminderId = input.optString("reminderId", "");
        String companionId = input.optString("companionId", "");
        String messageId = input.optString("messageId", "");
        String text = input.optString("text", "").trim();
        if (!isValidId(reminderId) || !CompanionIdentity.isValid(companionId) || !isValidId(messageId) || text.isEmpty() || text.length() > 1000) {
            throw new IllegalArgumentException("REMINDER_INVALID_INPUT");
        }
        long requestedAtUtc = input.getLong("requestedAtUtc");
        long dueAtUtc = input.getLong("dueAtUtc");
        long expiresAtUtc = input.optLong("expiresAtUtc", dueAtUtc + DEFAULT_LATE_GRACE_MS);
        int incomingGen = input.optInt("generation", 1);
        JSONObject existing = records.get(reminderId);
        if (existing != null) {
            if (!companionId.equals(existing.optString("companionId"))) {
                throw new IllegalArgumentException("REMINDER_SCOPE_MISMATCH");
            }
            if (incomingGen < existing.optInt("generation", 1)) {
                return copy(existing);
            }
            // Same-generation retries must never restore an earlier fallback
            // over a personalized pair or replay a terminal appointment.
            if (incomingGen == existing.optInt("generation", 1)) {
                return copy(existing);
            }
        }
        JSONObject row = new JSONObject();
        row.put("reminderId", reminderId);
        row.put("companionId", companionId);
        row.put("companionName", input.optString("companionName", companionId));
        row.put("sourceMessageId", input.optString("sourceMessageId", ""));
        row.put("generation", Math.max(1, incomingGen));
        row.put("requestedAtUtc", requestedAtUtc);
        row.put("dueAtUtc", dueAtUtc);
        if (input.has("elapsedDue") && !input.isNull("elapsedDue")) row.put("elapsedDue", input.getLong("elapsedDue"));
        if (input.has("bootCount") && !input.isNull("bootCount")) row.put("bootCount", input.getInt("bootCount"));
        row.put("messageId", messageId);
        row.put("text", text);
        row.put("topic", input.optString("topic", ""));
        row.put("appointmentKind", "contact".equals(input.optString("appointmentKind")) ? "contact" : "reminder");
        String confirmationId = input.optString("confirmationMessageId", "");
        if (isValidId(confirmationId)) row.put("confirmationMessageId", confirmationId);
        String contentState = input.optString("contentState", "legacy");
        if ("pending".equals(contentState)) row.put("contentState", "pending");
        else row.put("contentState", "legacy");
        row.put("expiresAtUtc", expiresAtUtc);
        row.put("state", "armed");
        row.put("alarmMode", input.optString("alarmMode", "inexact"));
        if (input.has("exactAllowed") && !input.isNull("exactAllowed")) row.put("exactAllowed", input.getBoolean("exactAllowed"));
        if (input.has("quietHours") && !input.isNull("quietHours")) row.put("quietHours", new JSONObject(input.getJSONObject("quietHours").toString()));
        if (input.has("timeZone") && !input.isNull("timeZone")) row.put("timeZone", input.optString("timeZone", ""));
        row.put("missed", false);
        // For v9, a reschedule uses a new identity. Atomically arm it and
        // fence the previous armed generation, retaining an already-fired receipt.
        String replacesId = input.optString("replacesReminderId", "");
        JSONObject previous = null;
        if (!replacesId.isEmpty()) {
            if (!isValidId(replacesId) || replacesId.equals(reminderId))
                throw new IllegalArgumentException("REMINDER_INVALID_REPLACEMENT");
            previous = records.get(replacesId);
            if (previous != null && !companionId.equals(previous.optString("companionId")))
                throw new IllegalArgumentException("REMINDER_SCOPE_MISMATCH");
            if (previous != null && "armed".equals(previous.optString("state"))) {
                if (input.optInt("replacesGeneration", -1) != previous.optInt("generation"))
                    throw new IllegalArgumentException("REMINDER_STALE_REPLACEMENT");
                JSONObject fenced = copy(previous);
                fenced.put("state", "cancelled").put("generation", previous.optInt("generation") + 1);
                records.put(replacesId, fenced);
            }
        }
        records.put(reminderId, row);
        try { persist(); }
        catch (Exception failure) {
            if (existing == null) records.remove(reminderId); else records.put(reminderId, existing);
            if (previous != null) records.put(replacesId, previous);
            throw failure;
        }
        return copy(row);
    }

    /** Update only the pre-armed generation, before its absolute deadline.
     * Claim/cancel/personalization share this store monitor and durable file. */
    synchronized JSONObject personalize(JSONObject input, long nowUtc) throws Exception {
        String id = input.optString("reminderId", "");
        JSONObject row = records.get(id);
        if (row == null) return null;
        if (!row.optString("companionId").equals(input.optString("companionId"))) return null;
        if (row.optInt("generation") != input.optInt("generation", -1)
                || !"armed".equals(row.optString("state"))
                || !"pending".equals(row.optString("contentState"))
                || nowUtc >= row.optLong("dueAtUtc", 0L)) return copy(row);
        String confirmation = input.optString("confirmation", "").trim();
        String due = input.optString("due", "").trim();
        String kind = input.optString("kind", "persona");
        if (!("persona".equals(kind) || "fallback".equals(kind))
                || !validPairText(confirmation) || !validPairText(due))
            throw new IllegalArgumentException("REMINDER_INVALID_PAIR");
        JSONObject next = copy(row);
        next.put("text", due);
        next.put("confirmationText", confirmation);
        next.put("contentState", kind);
        records.put(id, next);
        try { persist(); }
        catch (Exception failure) { records.put(id, row); throw failure; }
        return copy(next);
    }

    private static boolean validPairText(String text) {
        return !text.isEmpty() && text.codePointCount(0, text.length()) <= 500
            && text.codePoints().noneMatch(c -> c < 32 || c == 127);
    }

    synchronized JSONObject updateAlarmMode(String reminderId, String alarmMode, boolean exactAllowed) throws Exception {
        JSONObject row = records.get(reminderId);
        if (row == null) return null;
        row.put("alarmMode", alarmMode);
        row.put("exactAllowed", exactAllowed);
        persist();
        return copy(row);
    }

    synchronized int cancel(String reminderId, String companionId, String sourceMessageId, String state) throws Exception {
        return cancel(reminderId, companionId, sourceMessageId, state, -1);
    }

    synchronized int cancel(String reminderId, String companionId, String sourceMessageId, String state, int generation) throws Exception {
        String terminal = "blocked".equals(state) ? "blocked" : "cancelled";
        int count = 0;
        for (JSONObject row : records.values()) {
            String current = row.optString("state");
            if (!"armed".equals(current) && !"claimed".equals(current)) continue;
            boolean match;
            if (reminderId != null && !reminderId.isEmpty()) {
                match = reminderId.equals(row.optString("reminderId"))
                    && (companionId == null || companionId.isEmpty() || companionId.equals(row.optString("companionId")));
            } else if (companionId != null && !companionId.isEmpty() && sourceMessageId != null && !sourceMessageId.isEmpty()) {
                match = companionId.equals(row.optString("companionId"))
                    && sourceMessageId.equals(row.optString("sourceMessageId"));
            } else if (companionId != null && !companionId.isEmpty()) {
                match = companionId.equals(row.optString("companionId"));
            } else {
                match = false;
            }
            if (match && (generation < 0 || generation == row.optInt("generation"))) {
                row.put("state", terminal);
                row.put("generation", row.optInt("generation", 1) + 1);
                count++;
            }
        }
        if (count > 0) persist();
        return count;
    }

    synchronized List<JSONObject> claimDue(long nowUtc, long lateGraceMs) throws Exception {
        List<JSONObject> claimed = new ArrayList<>();
        for (JSONObject row : records.values()) {
            if (!"armed".equals(row.optString("state"))) continue;
            long dueAtUtc = row.optLong("dueAtUtc", Long.MAX_VALUE);
            if (dueAtUtc > nowUtc) continue;
            long expiresAtUtc = row.optLong("expiresAtUtc", dueAtUtc + lateGraceMs);
            long lateMs = Math.max(0L, nowUtc - dueAtUtc);
            boolean withinGrace = lateMs <= lateGraceMs || nowUtc <= expiresAtUtc;
            row.put("firedAtUtc", nowUtc);
            row.put("state", withinGrace ? "due_committed" : "expired");
            row.put("missed", !withinGrace);
            claimed.add(copy(row));
        }
        if (!claimed.isEmpty()) persist();
        return claimed;
    }

    synchronized void markNotified(String reminderId, String outcome) throws Exception {
        JSONObject row = records.get(reminderId);
        if (row == null) return;
        row.put("noticeOutcome", outcome == null ? "unknown" : outcome);
        persist();
    }

    synchronized boolean markChatReconciled(String reminderId, long atUtc) throws Exception {
        return markChatReconciled(reminderId, -1, atUtc);
    }

    synchronized boolean markChatReconciled(String reminderId, int generation, long atUtc) throws Exception {
        JSONObject row = records.get(reminderId);
        if (row == null || (generation >= 0 && row.optInt("generation") != generation)
                || !("due_committed".equals(row.optString("state")) || "expired".equals(row.optString("state"))
                    || "chat_reconciled".equals(row.optString("state")))) return false;
        row.put("chatCommittedAtUtc", atUtc);
        if ("due_committed".equals(row.optString("state"))) {
            row.put("state", "chat_reconciled");
        }
        persist();
        return true;
    }

    synchronized JSONObject nextArmed() {
        JSONObject earliest = null;
        long bestDue = Long.MAX_VALUE;
        for (JSONObject row : records.values()) {
            if (!"armed".equals(row.optString("state"))) continue;
            long due = row.optLong("dueAtUtc", Long.MAX_VALUE);
            if (earliest == null || due < bestDue) {
                earliest = row;
                bestDue = due;
            }
        }
        return earliest == null ? null : copy(earliest);
    }

    synchronized int armedCount() {
        int n = 0;
        for (JSONObject row : records.values()) if ("armed".equals(row.optString("state"))) n++;
        return n;
    }

    synchronized List<JSONObject> listDueUnreconciled() {
        List<JSONObject> out = new ArrayList<>();
        for (JSONObject row : records.values()) {
            String state = row.optString("state");
            if (("due_committed".equals(state) || "expired".equals(state)) && !row.has("chatCommittedAtUtc")) {
                out.add(copy(row));
            }
        }
        out.sort(Comparator.comparingLong(r -> r.optLong("dueAtUtc", 0L)));
        return out;
    }

    synchronized List<JSONObject> listAll(String companionId) {
        List<JSONObject> out = new ArrayList<>();
        for (JSONObject row : records.values()) {
            if (companionId == null || companionId.isEmpty() || companionId.equals(row.optString("companionId"))) {
                out.add(copy(row));
            }
        }
        out.sort(Comparator.comparingLong(r -> r.optLong("dueAtUtc", 0L)));
        return out;
    }

    static boolean isQuietHoursNow(JSONObject quietHours, long nowUtc, String zoneId) {
        if (quietHours == null || !quietHours.optBoolean("enabled", false)) return false;
        String start = quietHours.optString("start", "");
        String end = quietHours.optString("end", "");
        if (!start.matches("\\d\\d:\\d\\d") || !end.matches("\\d\\d:\\d\\d")) return false;
        int startMin = Integer.parseInt(start.substring(0, 2)) * 60 + Integer.parseInt(start.substring(3, 5));
        int endMin = Integer.parseInt(end.substring(0, 2)) * 60 + Integer.parseInt(end.substring(3, 5));
        if (startMin == endMin) return false;
        ZoneId zone;
        try { zone = (zoneId != null && !zoneId.isEmpty()) ? ZoneId.of(zoneId) : ZoneId.systemDefault(); }
        catch (Exception ignored) { zone = ZoneId.systemDefault(); }
        ZonedDateTime local = Instant.ofEpochMilli(nowUtc).atZone(zone);
        int current = local.getHour() * 60 + local.getMinute();
        return startMin < endMin ? (current >= startMin && current < endMin) : (current >= startMin || current < endMin);
    }

    private static JSONObject copy(JSONObject source) {
        try { return new JSONObject(source.toString()); }
        catch (Exception impossible) { throw new AssertionError(impossible); }
    }
}
