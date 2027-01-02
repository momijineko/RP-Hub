package com.momijineko.rphub.colab;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

final class ColabMcp {
    static String request(String session, String execution, String python) throws Exception {
        JSONObject args =
                new JSONObject()
                        .put("session", session)
                        .put("executionId", execution)
                        .put("code", python);
        JSONObject params = new JSONObject().put("name", "execute_code").put("arguments", args);
        return new JSONObject()
                .put("jsonrpc", "2.0")
                .put("id", 1)
                .put("method", "tools/call")
                .put("params", params)
                .toString();
    }

    static String category(String raw) {
        String upper = raw.toUpperCase(Locale.ROOT);
        for (String code :
                new String[] {
                    "UNAVAILABLE",
                    "DEADLINE_EXCEEDED",
                    "RESOURCE_EXHAUSTED",
                    "NOT_FOUND",
                    "PERMISSION_DENIED",
                    "INVALID_ARGUMENT",
                    "FAILED_PRECONDITION",
                    "UNAUTHENTICATED",
                    "INTERNAL"
                }) {
            if (upper.contains(code)) return "MCP_" + code;
        }
        return "MCP_ERROR";
    }

    // A stream can carry progress notifications before its terminal JSON-RPC message.
    static JSONObject terminal(String raw) throws Exception {
        String text = raw.trim();
        if (text.startsWith("{")) return new JSONObject(text);
        JSONObject last = null;
        for (String block : text.replace("\r\n", "\n").split("\n\n+")) {
            StringBuilder data = new StringBuilder();
            for (String line : block.split("\n")) {
                if (line.startsWith("data:")) data.append(line.substring(5).trim()).append('\n');
            }
            String event = data.toString().trim();
            if (!event.startsWith("{")) continue;
            JSONObject rpc = new JSONObject(event);
            if (rpc.has("id") && (rpc.has("result") || rpc.has("error"))) last = rpc;
        }
        if (last == null) throw new Stop("MCP_EMPTY");
        return last;
    }

    static JSONObject parse(String response, String stage, String session, String execution)
            throws Exception {
        JSONObject rpc = terminal(response);
        if (rpc.has("error")) throw new Stop(category(rpc.toString()));
        if (rpc.optInt("id", -1) != 1) throw new Stop("MCP_ID");
        JSONObject out = rpc.getJSONObject("result");
        if (out.optBoolean("isError")) throw new Stop(category(out.toString()));
        JSONObject structured = out.optJSONObject("structuredContent");
        if (structured == null) structured = out.optJSONObject("structured_content");
        if (structured == null && out.has("stdout")) structured = out;
        String stdout = "";
        if (structured == null) {
            JSONArray parts = out.optJSONArray("content");
            for (int i = 0; parts != null && i < parts.length(); i++) {
                String t = parts.getJSONObject(i).optString("text", "").trim();
                if (t.startsWith("{")) {
                    JSONObject candidate = new JSONObject(t);
                    if (candidate.has("stdout") || candidate.has("executionError")) {
                        structured = candidate;
                        break;
                    }
                }
                if (t.contains("RPH_RESULT=")) stdout = t;
            }
        }
        if (structured != null) {
            if (structured.has("executionId")
                    && !execution.equals(structured.optString("executionId")))
                throw new Stop("MCP_EXEC_ID");
            if (structured.has("session") && !session.equals(structured.optString("session")))
                throw new Stop("MCP_SESSION");
            if (structured.has("executionError") && !structured.isNull("executionError"))
                throw new Stop(
                        "PY_" + safeKind(structured.optJSONObject("executionError"), "name"));
            stdout = structured.optString("stdout", "");
            if (!stdout.contains("RPH_RESULT=") && structured.optBoolean("outputTruncated"))
                throw new Stop("MCP_TRUNCATED");
        }
        int pos = stdout.lastIndexOf("RPH_RESULT=");
        if (pos < 0) throw new Stop("MCP_OUTPUT");
        JSONObject result =
                new JSONObject(
                        stdout.substring(pos + "RPH_RESULT=".length()).trim().split("\n", 2)[0]);
        if (!stage.equals(result.optString("stage"))) throw new Stop("MCP_STAGE");
        if (!result.optBoolean("ok")) {
            int http = result.optInt("http", 0);
            throw new Stop(
                    "PY_"
                            + safeKind(result, "kind")
                            + (http >= 400 && http < 600 ? "_" + http : ""));
        }
        return result;
    }

    private static String safeKind(JSONObject obj, String field) {
        String k = obj == null ? "" : obj.optString(field);
        switch (k) {
            case "ImportError":
            case "ModuleNotFoundError":
            case "RuntimeError":
            case "OSError":
            case "ValueError":
            case "FileNotFoundError":
            case "MemoryError":
            case "OutOfMemoryError":
            case "AssertionError":
            case "HTTPError":
            case "ConnectionError":
            case "ReadTimeout":
            case "CalledProcessError":
            case "TimeoutExpired":
            case "TypeError":
            case "NameError":
            case "SyntaxError":
            case "KeyError":
            case "AttributeError":
                return k;
            default:
                return "ERROR";
        }
    }
}
