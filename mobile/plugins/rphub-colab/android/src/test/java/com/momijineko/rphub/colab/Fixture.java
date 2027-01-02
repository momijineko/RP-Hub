package com.momijineko.rphub.colab;

import static com.momijineko.rphub.colab.ColabHttp.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.UUID;

/** Test sources only. No network access and no Google credentials. */
final class Fixture
        implements Transport, ColabSession.Journal, ColabSession.Listener, ColabSession.Clock {
    static final String PRINCIPAL = "sample-principal",
            OAUTH = "test-only-grant",
            PROXY = "test-only-proxy";
    static final String OP = "operations/operation-80a37";
    String subject = PRINCIPAL, raw, name, cancelAt = "", breakAt = "", retry, fault = "";
    String proxy = "https://unit.prod.colab.dev/";
    long time = 1779000000000L;
    int creates, deletes, lists, ops, fileCalls, completions, interrupts, retryCount;
    boolean exists, noT4, noMcp, userGesture, zero;
    byte[] png = {5, 7, 0, 3, 1}, received;
    ArrayList<String> stages = new ArrayList<>();
    HashSet<String> executed = new HashSet<>();
    ColabSession trial;
    String[] models = {"T4"};
    String assigned = "T4";
    String drawn;
    int requests = 1, selected = 0, denials = 0;
    ArrayList<String> attempts = new ArrayList<>();
    ArrayList<ImageRequest> images = new ArrayList<>();

    @Override
    public ImageRequest next(long ms) throws Exception {
        expect(ms <= ColabSession.IDLE_MS && ms > 0);
        if (requests-- <= 0) {
            time += ms;
            return null;
        }
        ImageRequest request = new ImageRequest("test", "negative", "768x768", 318);
        images.add(request);
        return request;
    }

    ColabSession init() {
        return trial = new ColabSession(this, this, this, this, OAUTH);
    }

    ColabSession.Result run() throws Exception {
        init().prepare();
        userGesture = true;
        return trial.run("pass", "{}", selected);
    }

    static void expect(boolean ok) {
        if (!ok) throw new AssertionError("fixture contract");
    }

    @Override
    public long now() {
        return time;
    }

    @Override
    public void pause(long ms) {
        time += ms;
    }

    @Override
    public void changed(String phase) {
        stages.add(phase);
        if (phase.equals(cancelAt)) trial.cancel("CANCELLED");
    }

    @Override
    public void received(ImageRequest req, byte[] data) throws Exception {
        if ("decode".equals(fault)) throw new Stop("PNG_DECODE");
        received = data;
    }

    @Override
    public void write(ColabSession.Ticket t) throws Exception {
        if ("storage".equals(fault)) throw new IOException("disk");
        raw = t.json().toString();
        expect(!raw.contains(PRINCIPAL) && !raw.contains(OAUTH) && !raw.contains(PROXY));
    }

    @Override
    public ColabSession.Ticket read() throws Exception {
        return raw == null ? null : ColabSession.Ticket.parse(raw);
    }

    @Override
    public void clear() {
        raw = null;
    }

    @Override
    public void interrupt() {
        interrupts++;
    }

    private Reply reply(int code, String text) {
        return new Reply(code, text.getBytes(StandardCharsets.UTF_8));
    }

    private Reply ok(JSONObject obj) {
        return reply(200, obj.toString());
    }

    private JSONObject key() throws Exception {
        return new JSONObject()
                .put("variant", "VARIANT_GPU")
                .put("accelerator", assigned)
                .put("shape", "SHAPE_STANDARD");
    }

    private JSONObject machine() throws Exception {
        return new JSONObject()
                .put("runtimeSpec", key())
                .put("name", name)
                .put("connectionInfo", new JSONObject().put("url", proxy).put("token", PROXY));
    }

    private Reply stageCall(String body, JSONObject request) throws Exception {
        JSONObject params = request.getJSONObject("params");
        expect("execute_code".equals(params.getString("name")));
        JSONObject args = params.getJSONObject("arguments");
        String session = args.getString("session");
        String execution = args.getString("executionId");
        String python = args.getString("code");
        expect(exists && session.equals(name + "/sessions/rphub-image") && !args.has("runtime"));
        expect(
                !python.contains(OAUTH)
                        && !python.contains(PROXY)
                        && UUID.fromString(execution).version() == 4);
        String phase = python.substring(python.lastIndexOf("rph_run('") + 9).split("'")[0];
        if (phase.equals("boot")) {
            expect(python.startsWith("RPH_JOB = '" + name.substring(9) + "'\nRPH_MODEL = "));
        }
        if (phase.equals("draw")) {
            String encoded = python.split("'")[3];
            byte[] input = new byte[encoded.length() / 2];
            for (int i = 0; i < input.length; i++)
                input[i] = (byte) Integer.parseInt(encoded.substring(i * 2, i * 2 + 2), 16);
            JSONObject image = new JSONObject(new String(input, StandardCharsets.UTF_8));
            drawn = image.getString("id");
            expect(image.getLong("seed") == 318 && image.getString("prompt").length() > 0);
            if ("slowDraw".equals(fault)) time += ColabSession.DRAW_MS;
        }
        if ("timeout".equals(fault) && phase.equals("verify")) time += 495000;
        if ("transient".equals(fault) && phase.equals("draw")) {
            retryCount++;
            if (retry == null) {
                retry = body;
                throw new java.net.SocketTimeoutException("private");
            }
            expect(retry.equals(body));
        }
        expect(executed.add(execution));
        JSONObject out = new JSONObject().put("stage", phase).put("ok", true);
        if (phase.equals(breakAt)) {
            out.put("ok", false).put("kind", "ValueError").put("message", PRINCIPAL);
        } else
            switch (phase) {
                case "boot":
                    out.put("gpu", assigned).put("guard", true);
                    break;
                case "download":
                    out.put("bytes", ColabSession.MODEL_BYTES);
                    break;
                case "verify":
                    out.put("files", "corrupt".equals(fault) ? 17 : 18);
                    break;
                case "load":
                    out.put("cuda", true);
                    break;
                case "draw":
                    out.put("id", drawn)
                            .put("width", 768)
                            .put("height", 768)
                            .put("bytes", png.length)
                            .put("sha256", digest(png));
                    break;
                default:
                    throw new AssertionError("unexpected phase");
            }
        JSONObject result =
                new JSONObject()
                        .put("session", session)
                        .put("executionId", execution)
                        .put("stdout", "RPH_RESULT=" + out + "\n");
        JSONObject envelope = new JSONObject();
        if (phase.equals("verify"))
            envelope.put(
                    "content",
                    new JSONArray()
                            .put(
                                    new JSONObject()
                                            .put("text", result.toString())
                                            .put("type", "text")));
        else envelope.put("structuredContent", result);
        String s =
                new JSONObject()
                        .put("jsonrpc", "2.0")
                        .put("id", 1)
                        .put("result", envelope)
                        .toString();
        return reply(
                200,
                "event: message\r\ndata: {\"method\":\"notifications/progress\"}\r\n\r\ndata: "
                        + s
                        + "\r\n\r\n");
    }

    @Override
    public Reply send(
            String method, String url, String auth, boolean runtime, String data, int seconds)
            throws Exception {
        time += 1050;
        checkDestination(url, runtime);
        if (runtime) {
            expect(PROXY.equals(auth) && method.equals("GET") && exists);
            String id = name.substring(9);
            String base = proxy + "files/content/" + id + "/";
            if (url.equals(base + "ready.txt"))
                return reply(200, "badProbe".equals(fault) ? "bad" : id);
            expect(url.equals(base + drawn + ".png"));
            fileCalls++;
            if (fileCalls == 1 && "refresh".equals(fault)) return reply(404, "");
            return new Reply(200, "digest".equals(fault) ? new byte[] {2} : png);
        }
        expect(OAUTH.equals(auth));
        if (url.equals(PROFILE))
            return ok(new JSONObject().put("sub", subject).put("email", "tester@example.invalid"));
        if (url.equals(BALANCE))
            return reply(200, ")]}'\n{\"currentBalance\":" + (zero ? "0" : "176.38") + "}");
        if (url.equals(API + "runtimespecs")) {
            JSONArray specs = new JSONArray();
            for (String model : models)
                specs.put(
                        new JSONObject()
                                .put("eligible", !noT4)
                                .put("key", key().put("accelerator", model)));
            return ok(new JSONObject().put("runtimeSpecs", specs));
        }
        if (url.equals(MCP)) {
            expect(method.equals("POST"));
            JSONObject request = new JSONObject(data);
            if (request.getString("method").equals("tools/list"))
                return reply(
                        200,
                        "{\"id\":1,\"result\":{\"tools\":[{\"name\":\""
                                + (noMcp ? "none" : "execute_code")
                                + "\"}]}}");
            return stageCall(data, request);
        }
        if (url.equals(API + "runtimes")) {
            lists++;
            JSONArray a =
                    new JSONArray().put(new JSONObject().put("name", "runtimes/never-delete"));
            if (exists
                    || ("listLag".equals(fault) && deletes > 0 && lists < 4)
                    || ("staleList".equals(fault) && deletes > 0)) a.put(machine());
            return ok(new JSONObject().put("runtimes", a));
        }
        if (url.startsWith(API + "runtimes?")) {
            expect(userGesture && method.equals("POST") && !exists);
            creates++;
            String[] tokens =
                    url.substring((API + "runtimes?runtimeId=").length()).split("&requestId=");
            name = "runtimes/" + tokens[0];
            expect(
                    tokens[0].matches(ColabSession.NAME_RULE)
                            && UUID.fromString(tokens[1]).version() == 4);
            if (raw != null) expect(name.equals(read().name()));
            JSONObject spec = new JSONObject(data).getJSONObject("runtimeSpec");
            assigned = spec.getString("accelerator");
            expect(
                    spec.getString("shape").equals("SHAPE_STANDARD")
                            && !attempts.contains(assigned));
            attempts.add(assigned);
            if (denials-- > 0) {
                if ("precondition".equals(fault)) return new Reply(400, new byte[0], true);
                return reply(200, "{\"done\":true,\"error\":{\"code\":9}}");
            }
            if ("partialDenial".equals(fault)) return reply(200, "{\"error\":{\"code\":9}}");
            if ("quota".equals(fault)) return reply(429, "");
            if ("conflict".equals(fault)) return reply(409, "");
            if ("opConflict".equals(fault))
                return reply(200, "{\"done\":true,\"error\":{\"code\":6}}");
            if ("unverifiedGpu".equals(fault)) {
                exists = true;
                assigned = "A100";
                throw new IOException("lost");
            }
            if ("lostCreate".equals(fault) || "noResponse".equals(fault)) {
                exists = fault.equals("lostCreate");
                throw new IOException("simulated lost response");
            }
            if ("cancelCreate".equals(fault)) trial.cancel("CANCELLED");
            return ok(new JSONObject().put("name", OP));
        }
        if (url.equals(API + OP)) {
            ops++;
            if (ops == 1 || "delayed".equals(fault)) return ok(new JSONObject().put("name", OP));
            if ("denied".equals(fault)) return reply(200, "{\"done\":true,\"error\":{\"code\":9}}");
            exists = true;
            return ok(
                    new JSONObject().put("name", OP).put("done", true).put("response", machine()));
        }
        expect(url.equals(API + name) && name != null);
        if (method.equals("DELETE")) {
            deletes++;
            if ("failedRelease".equals(fault)) return reply(403, "");
            if ("retryRelease".equals(fault) && deletes == 1) return reply(503, "");
            boolean present = exists;
            exists = false;
            return reply(present ? 200 : 404, "{}");
        }
        expect(method.equals("GET"));
        if (!exists) completions++;
        if (exists && "wrongGpu".equals(fault))
            return ok(machine().put("runtimeSpec", key().put("accelerator", "G4")));
        if (exists && "wrongName".equals(fault))
            return ok(machine().put("name", "runtimes/unrelated"));
        return exists ? ok(machine()) : reply(404, "");
    }
}
