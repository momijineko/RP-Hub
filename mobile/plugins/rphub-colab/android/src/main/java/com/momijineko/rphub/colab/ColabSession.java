package com.momijineko.rphub.colab;

import static com.momijineko.rphub.colab.ColabHttp.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

/** One user-confirmed GPU session. All network and journal calls run on a single worker. */
final class ColabSession {
    static final long MODEL_BYTES = 6941188051L;
    static final long IDLE_MS = 10 * 60_000L;
    static final long SESSION_MS = 40 * 60_000L;
    static final long DRAW_MS = 180_000L;
    static final int WORK_SECONDS = 480;
    static final String PREFIX = "rphub-img-";
    static final String NAME_RULE = "rphub-img-[0-9a-f]{32}";

    interface Journal {
        Ticket read() throws Exception;

        void write(Ticket ticket) throws Exception;

        void clear() throws Exception;
    }

    interface Listener {
        void changed(String stage);

        ImageRequest next(long timeoutMs) throws Exception;

        void received(ImageRequest request, byte[] png) throws Exception;
    }

    interface Clock {
        // Elapsed time for deadlines. Only the persisted ticket needs a wall-clock timestamp.
        long now();

        default long wallTime() {
            return now();
        }

        void pause(long millis) throws Exception;
    }

    static final class Ticket {
        final String id, owner;
        final long created;
        final Gpu gpu;
        String operation = "";
        boolean assigned;

        Ticket(String id, String owner, long created, Gpu gpu) throws Stop {
            if (!id.matches(NAME_RULE) || !owner.matches("[a-f0-9]{64}")) throw new Stop("JOURNAL");
            this.id = id;
            this.owner = owner;
            this.created = created;
            this.gpu = gpu;
        }

        String name() {
            return "runtimes/" + id;
        }

        JSONObject json() throws Exception {
            return new JSONObject()
                    .put("id", id)
                    .put("owner", owner)
                    .put("created", created)
                    .put("gpu", gpu.key())
                    .put("operation", operation)
                    .put("assigned", assigned);
        }

        static Ticket parse(String raw) throws Exception {
            JSONObject o = new JSONObject(raw);
            Ticket t =
                    new Ticket(
                            o.getString("id"),
                            o.getString("owner"),
                            o.getLong("created"),
                            Gpu.parse(o.getJSONObject("gpu")));
            t.operation = o.getString("operation");
            t.assigned = o.getBoolean("assigned");
            if (!t.operation.isEmpty()) checkOp(t.operation);
            return t;
        }
    }

    static final class Ready {
        final String owner, email;
        final double balance;
        final List<Gpu> gpus;
        final long checked;

        Ready(String owner, String email, double balance, List<Gpu> gpus, long checked) {
            this.owner = owner;
            this.email = email;
            this.balance = balance;
            this.gpus = Collections.unmodifiableList(gpus);
            this.checked = checked;
        }
    }

    static final class Result {
        volatile String stage = "account",
                error = "",
                at = "",
                release = "NOT_CREATED",
                cleanupError = "";
    }

    volatile String gpu = "";

    interface Renewal {
        String renew(String email, String expired) throws Exception;
    }

    private final Renewal renewal;
    private boolean renewalAttempted;
    private final Transport net;
    private final Journal journal;
    private final Listener ui;
    private final Clock clock;
    private String token;
    private Ticket ticket;
    private long deadline;
    private volatile boolean cleaning;
    private volatile String halt = "";
    final Result result = new Result();
    private Ready prepared;

    ColabSession(Transport net, Journal journal, Listener ui, Clock clock, String token) {
        this(net, journal, ui, clock, token, null);
    }

    ColabSession(
            Transport net,
            Journal journal,
            Listener ui,
            Clock clock,
            String token,
            Renewal renewal) {
        this.renewal = renewal;
        this.net = net;
        this.journal = journal;
        this.ui = ui;
        this.clock = clock;
        this.token = token;
    }

    synchronized void cancel(String reason) {
        if (cleaning || !halt.isEmpty()) return;
        halt = reason;
        net.interrupt();
    }

    private void check() throws Stop {
        if (cleaning) return;
        if (!halt.isEmpty()) throw new Stop(halt);
        if (deadline > 0 && clock.now() >= deadline) throw new Stop("TIME_LIMIT");
    }

    private void stage(String stage) {
        result.stage = stage;
        try {
            ui.changed(stage);
        } catch (RuntimeException ignored) {
        }
    }

    private Reply call(String method, String url, String payload, int timeout) throws Exception {
        check();
        Reply response = net.send(method, url, token, false, payload, timeout);
        if (response.status != 401 || prepared == null || renewal == null || renewalAttempted)
            return response;
        // Cached Play grants may expire during a warm session. Never repeat a create or mix
        // accounts. The create POST and runtime proxy downloads use separate code paths.
        check();
        renewalAttempted = true;
        String fresh;
        try {
            fresh = renewal.renew(prepared.email, token);
        } catch (Exception failure) {
            throw new Stop("HTTP_401");
        }
        JSONObject profile = net.send("GET", PROFILE, fresh, false, null, 12).ok().json();
        if (!prepared.owner.equals(owner(profile))) throw new Stop("ACCOUNT_CHANGED");
        token = fresh;
        check();
        return net.send(method, url, token, false, payload, timeout);
    }

    private JSONObject get(String url) throws Exception {
        return call("GET", url, null, cleaning ? 8 : 16).ok().json();
    }

    private void waitFor(long millis) throws Exception {
        check();
        clock.pause(millis);
        check();
    }

    private static void checkOp(String op) throws Stop {
        if (!op.matches("operations/[A-Za-z0-9_~.=+:-]{1,1024}")
                || op.endsWith("/.")
                || op.endsWith("/..")) throw new Stop("OP_NAME");
    }

    private String owner(JSONObject profile) throws Exception {
        String sub = profile.optString("sub", "");
        if (sub.isEmpty() || "null".equals(sub)) throw new Stop("NO_SUB");
        return digest(("rphub-colab/v1/" + sub).getBytes(StandardCharsets.UTF_8));
    }

    Ready prepare() throws Exception {
        return prepare(null);
    }

    Ready prepare(String expectedOwner) throws Exception {
        if (journal.read() != null) throw new Stop("PENDING_RELEASE");
        stage("account");
        JSONObject profile = get(PROFILE);
        String owner = owner(profile);
        if (expectedOwner != null && !expectedOwner.equals(owner))
            throw new Stop("ACCOUNT_CHANGED");
        stage("balance");
        Object b = get(BALANCE).opt("currentBalance");
        if (!(b instanceof Number) || !Double.isFinite(((Number) b).doubleValue()))
            throw new Stop("NO_BALANCE");
        if (((Number) b).doubleValue() <= 0) throw new Stop("ZERO_BALANCE");
        stage("spec");
        List<Gpu> key = Gpu.eligible(get(API + "runtimespecs"));
        stage("mcp");
        JSONObject tools =
                ColabMcp.terminal(
                        call(
                                        "POST",
                                        MCP,
                                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\",\"params\":{}}",
                                        20)
                                .ok()
                                .text());
        if (tools.has("error")) throw new Stop(ColabMcp.category(tools.toString()));
        JSONArray list = tools.getJSONObject("result").getJSONArray("tools");
        boolean found = false;
        for (int i = 0; i < list.length(); i++)
            if ("execute_code".equals(list.getJSONObject(i).optString("name"))) found = true;
        if (!found) throw new Stop("NO_EXECUTE");
        check();
        prepared =
                new Ready(
                        owner,
                        profile.optString("email", "已选择 Google 账号"),
                        ((Number) b).doubleValue(),
                        key,
                        clock.now());
        return prepared;
    }

    private boolean listed(Ticket t) throws Exception {
        JSONObject response = get(API + "runtimes");
        if (response.has("nextPageToken") && !response.optString("nextPageToken").isEmpty())
            throw new Stop("LIST_PARTIAL");
        if (response.has("runtimes") && response.optJSONArray("runtimes") == null)
            throw new Stop("LIST_FORMAT");
        JSONArray list = response.optJSONArray("runtimes");
        for (int i = 0; list != null && i < list.length(); i++)
            if (t.name().equals(list.getJSONObject(i).getString("name"))) return true;
        return false;
    }

    private void discard(String status) throws Exception {
        // A local storage failure must never turn a refused allocation into a deletion attempt.
        ticket = null;
        journal.clear();
        result.release = status;
    }

    private static String rpcError(JSONObject e) {
        int code = e.optInt("code", -1);
        switch (code) {
            case 6:
                return "ALREADY_EXISTS";
            case 7:
                return "PERMISSION_DENIED";
            case 8:
                return "RESOURCE_EXHAUSTED";
            case 9:
                return "NO_CAPACITY_OR_QUOTA";
            case 16:
                return "UNAUTHENTICATED";
            default:
                return "OP_" + code;
        }
    }

    private void handleOp(JSONObject op) throws Exception {
        if (op.has("error")) {
            // A malformed pending operation cannot establish refusal or allow a fallback.
            if (!op.optBoolean("done") || op.has("response")) throw new Stop("OP_UNCERTAIN");
            String status = rpcError(op.getJSONObject("error"));
            discard("NOT_CREATED");
            throw new Stop(status);
        }
        JSONObject value = op.optJSONObject("response");
        if (value != null && !ticket.name().equals(value.optString("name")))
            throw new Stop("WRONG_RUNTIME");
        if (!op.optBoolean("done")) throw new Stop("OP_PENDING");
        ticket.assigned = true;
        journal.write(ticket);
    }

    private void validateName(JSONObject runtime) throws Stop {
        if (!ticket.name().equals(runtime.optString("name"))) throw new Stop("WRONG_RUNTIME");
    }

    private void validateRuntime(JSONObject runtime) throws Exception {
        validateName(runtime);
        if (!ticket.gpu.matches(runtime.optJSONObject("runtimeSpec"))) throw new Stop("WRONG_SPEC");
    }

    private JSONObject assign(Ready ready, Gpu selected) throws Exception {
        gpu = selected.label();
        stage("create");
        Ticket fresh =
                new Ticket(
                        PREFIX + UUID.randomUUID().toString().replace("-", ""),
                        ready.owner,
                        clock.wallTime(),
                        selected);
        if (listed(fresh)) throw new Stop("ID_COLLISION");
        String post = new JSONObject().put("runtimeSpec", selected.key()).toString();
        String url = API + "runtimes?runtimeId=" + fresh.id + "&requestId=" + UUID.randomUUID();
        check();
        journal.write(fresh);
        ticket = fresh;
        result.release = "PENDING";
        // This application never retries a create. Uncertain requests are reconciled by runtimeId.
        try {
            check();
        } catch (Stop e) {
            discard("NOT_CREATED");
            throw e;
        }
        Reply creation = net.send("POST", url, token, false, post, 32);
        if (creation.status >= 400 && creation.status < 500 && creation.status != 408) {
            discard("NOT_CREATED");
            throw new Stop(
                    creation.precondition ? "NO_CAPACITY_OR_QUOTA" : "HTTP_" + creation.status);
        }
        JSONObject op = creation.ok().json();
        if (!op.optBoolean("done") && !op.has("error")) {
            String opName = op.getString("name");
            checkOp(opName);
            fresh.operation = opName;
            journal.write(fresh);
        }
        long end = clock.now() + 100000;
        while (!op.optBoolean("done") && !op.has("error")) {
            if (clock.now() > end) throw new Stop("ALLOC_TIMEOUT");
            waitFor(2000);
            op = get(API + fresh.operation);
        }
        handleOp(op);
        check();
        for (int i = 0; i < 6; i++) {
            Reply r = call("GET", API + ticket.name(), null, 15);
            if (r.status == 200) {
                JSONObject runtime = r.json();
                validateRuntime(runtime);
                if (runtime.optJSONObject("connectionInfo") != null) return runtime;
            } else if (r.status != 404) r.ok();
            waitFor(1800);
        }
        throw new Stop("RUNTIME_NOT_READY");
    }

    private JSONObject runStage(String phase, String python) throws Exception {
        stage(phase);
        String session = ticket.name() + "/sessions/rphub-image";
        String execution = UUID.randomUUID().toString();
        String request = ColabMcp.request(session, execution, python);
        for (int i = 0; ; i++) {
            try {
                int seconds = (int) Math.max(1, Math.min(184, (deadline - clock.now()) / 1000));
                Reply reply = call("POST", MCP, request, seconds).ok();
                check();
                return ColabMcp.parse(reply.text(), phase, session, execution);
            } catch (Exception e) {
                check();
                if (i >= 2 || !Stop.temporary(Stop.reason(e))) throw e;
                waitFor(2000L << i);
            }
        }
    }

    private JSONObject allocate(int choice) throws Exception {
        List<Gpu> order = prepared.gpus;
        if (choice < 0 || choice > order.size()) throw new Stop("BAD_GPU");
        if (choice != 0) return assign(prepared, order.get(choice - 1));
        for (Gpu spec : order) {
            check();
            try {
                return assign(prepared, spec);
            } catch (Stop e) {
                // Only an explicit refusal without a live ticket allows a different request.
                if (ticket != null || !"NO_CAPACITY_OR_QUOTA".equals(e.code)) throw e;
            }
        }
        throw new Stop("NO_CAPACITY_OR_QUOTA");
    }

    private void initialize(String script, String manifest, JSONObject runtime) throws Exception {
        String setup =
                "RPH_JOB = '"
                        + ticket.id
                        + "'\nRPH_MODEL = "
                        + manifest
                        + "\nRPH_GPU = '"
                        + ticket.gpu.accelerator
                        + "'\n"
                        + script
                        + "\n";
        JSONObject boot = runStage("boot", setup + "rph_run('boot')");
        if (!ticket.gpu.accelerator.equals(boot.optString("gpu"))) throw new Stop("GPU");
        if (!boot.optBoolean("guard")) throw new Stop("NO_GUARD");
        stage("transfer");
        fetch(
                runtime,
                "ready.txt",
                ticket.id.length(),
                digest(ticket.id.getBytes(StandardCharsets.US_ASCII)));
        if (runStage("download", "rph_run('download')").optLong("bytes") != MODEL_BYTES)
            throw new Stop("MODEL_SIZE");
        if (runStage("verify", "rph_run('verify')").optInt("files") != 18)
            throw new Stop("MODEL_DIGEST");
        if (!runStage("load", "rph_run('load')").optBoolean("cuda")) throw new Stop("NO_CUDA");
    }

    private void serve(JSONObject runtime, long sessionEnd) throws Exception {
        deadline = sessionEnd;
        while (clock.now() < sessionEnd) {
            check();
            stage("ready");
            ImageRequest request = ui.next(Math.min(IDLE_MS, sessionEnd - clock.now()));
            if (request == null) return;
            check();
            deadline = Math.min(sessionEnd, clock.now() + DRAW_MS);
            JSONObject draw = runStage("draw", request.command());
            if (!request.id.equals(draw.optString("id"))
                    || draw.optInt("width") != request.width
                    || draw.optInt("height") != request.height
                    || draw.optLong("bytes") <= 0
                    || draw.optLong("bytes") > MAX_IMAGE
                    || !draw.optString("sha256").matches("[0-9a-f]{64}"))
                throw new Stop("IMAGE_METADATA");
            stage("fetch");
            byte[] png =
                    fetch(
                            runtime,
                            request.id + ".png",
                            draw.getLong("bytes"),
                            draw.getString("sha256"));
            check();
            ui.received(request, png);
            deadline = sessionEnd;
        }
    }

    private byte[] fetch(JSONObject runtime, String filename, long size, String sha)
            throws Exception {
        for (int i = 0; i < 3; i++) {
            check();
            try {
                if (i > 0) {
                    runtime = get(API + ticket.name());
                    validateRuntime(runtime);
                }
                JSONObject info = runtime.getJSONObject("connectionInfo");
                String url =
                        info.getString("url").replaceAll("/+$", "")
                                + "/files/content/"
                                + ticket.id
                                + "/"
                                + filename;
                checkDestination(url, true);
                Reply png = net.send("GET", url, info.getString("token"), true, null, 35).ok();
                check();
                if (png.bytes.length != size || !digest(png.bytes).equals(sha))
                    throw new Stop("FILE_DIGEST");
                return png.bytes;
            } catch (Exception e) {
                check();
                String c = Stop.reason(e);
                if (i >= 2 || !(Stop.temporary(c) || c.matches("HTTP_(401|403|404)|FILE_DIGEST")))
                    throw e;
                waitFor(1800L << i);
            }
        }
        throw new Stop("FETCH");
    }

    /** True only when both the individual resource and the complete list agree. */
    private boolean absent() throws Exception {
        Reply probe = call("GET", API + ticket.name(), null, 8);
        if (probe.status == 404) return !listed(ticket);
        // Reconciliation proves ownership before this point. A confirmed create can yield
        // unexpected hardware. Never run on it, but still release our exact runtime.
        validateName(probe.ok().json());
        return false;
    }

    // The create POST may have reached Google even if the phone never received a response.
    private void reconcile() throws Exception {
        for (int poll = 0; poll < 14; poll++) {
            if (!ticket.operation.isEmpty()) {
                Reply pending = call("GET", API + ticket.operation, null, 8);
                if (pending.status != 404) {
                    JSONObject op = pending.ok().json();
                    if (op.has("error") || op.optBoolean("done")) {
                        handleOp(op);
                        return;
                    }
                    if (poll == 13) throw new Stop("OP_PENDING");
                    clock.pause(2000);
                    continue;
                }
            }
            Reply probe = call("GET", API + ticket.name(), null, 8);
            if (probe.status == 200) {
                validateRuntime(probe.json());
                ticket.assigned = true;
                journal.write(ticket);
                return;
            }
            if (probe.status != 404) probe.ok();
            if (clock.wallTime() - ticket.created >= 120000 && !listed(ticket)) {
                discard("ABSENT");
                return;
            }
            if (poll == 13) throw new Stop("CREATE_UNCERTAIN");
            clock.pause(2000);
        }
    }

    private void release() {
        synchronized (this) {
            cleaning = true;
        }
        if (ticket == null) return;
        result.release = "PENDING";
        stage("release");
        for (int i = 0; i < 4; i++) {
            try {
                if (i > 0) clock.pause(1500L << (i - 1));
                if (!ticket.assigned) reconcile();
                if (ticket == null) return;
                if (absent()) {
                    discard("CONFIRMED");
                    return;
                }
                Reply deletion = call("DELETE", API + ticket.name(), null, 12);
                if (deletion.status != 404) deletion.ok();
                for (int q = 0; q < 4; q++) {
                    if (q != 0) clock.pause(1300);
                    if (absent()) {
                        discard("CONFIRMED");
                        return;
                    }
                }
                throw new Stop("STILL_VISIBLE");
            } catch (Exception e) {
                if (ticket == null && !"PENDING".equals(result.release)) return;
                String code = Stop.reason(e);
                if (ticket == null) {
                    result.cleanupError = code;
                    return;
                }
                if (i < 3 && (Stop.temporary(code) || code.equals("STILL_VISIBLE"))) continue;
                result.cleanupError = code;
                return;
            }
        }
    }

    private boolean used;

    private synchronized void consume() throws Stop {
        if (used) throw new Stop("ALREADY_USED");
        used = true;
    }

    void forget() {
        prepared = null;
        token = null;
    }

    Result run(String script, String manifest, int choice) throws Stop {
        consume();
        long started = clock.now();
        deadline = started + WORK_SECONDS * 1000L;
        try {
            check();
            if (prepared == null
                    || started < prepared.checked
                    || started - prepared.checked > 300000) throw new Stop("CHECK_EXPIRED");
            if (journal.read() != null) {
                result.release = "PENDING";
                throw new Stop("PENDING_RELEASE");
            }
            if (script == null || script.isEmpty() || manifest == null || manifest.isEmpty())
                throw new Stop("NO_ASSETS");
            JSONObject runtime = allocate(choice);
            initialize(script, manifest, runtime);
            serve(runtime, started + SESSION_MS);
        } catch (Exception e) {
            result.at = result.stage;
            result.error = halt.isEmpty() ? Stop.reason(e) : halt;
        } finally {
            try {
                release();
            } finally {
                forget();
                stage("done");
            }
        }
        return result;
    }

    Result recover() throws Stop {
        consume();
        result.release = "PENDING";
        try {
            Ticket pending = journal.read();
            if (pending == null) {
                result.release = "NOT_CREATED";
                throw new Stop("NO_PENDING");
            }
            stage("account");
            if (!pending.owner.equals(owner(get(PROFILE)))) throw new Stop("WRONG_ACCOUNT");
            ticket = pending;
            release();
        } catch (Exception e) {
            result.at = result.stage;
            result.error = Stop.reason(e);
        } finally {
            forget();
            stage("done");
        }
        return result;
    }
}
