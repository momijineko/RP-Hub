package com.momijineko.rphub.colab;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

interface Transport {
    Reply send(String method, String url, String auth, boolean runtime, String data, int seconds)
            throws Exception;

    void interrupt();
}

final class Reply {
    final int status;
    final byte[] bytes;
    final boolean precondition;

    Reply(int status, byte[] bytes) {
        this(status, bytes, false);
    }

    Reply(int status, byte[] bytes, boolean precondition) {
        this.status = status;
        this.bytes = bytes;
        this.precondition = precondition;
    }

    String text() {
        return new String(bytes, StandardCharsets.UTF_8);
    }

    JSONObject json() throws Exception {
        String s = text().trim();
        if (s.startsWith(")]}'")) s = s.substring(4).trim();
        try {
            return new JSONObject(s);
        } catch (JSONException e) {
            throw new Stop("FORMAT");
        }
    }

    Reply ok() throws Stop {
        if (status < 200 || status >= 300) throw new Stop("HTTP_" + status);
        return this;
    }
}

// The only strings surfaced in reports are closed status codes, never exception text.
final class Stop extends Exception {
    final String code;

    Stop(String code) {
        this.code = code;
    }

    static String reason(Exception e) {
        if (e instanceof Stop) return ((Stop) e).code;
        if (e instanceof SocketTimeoutException) return "TIMEOUT";
        if (e instanceof UnknownHostException) return "DNS";
        if (e instanceof SSLException) return "TLS";
        if (e instanceof IOException) return "NETWORK";
        if (e instanceof JSONException) return "FORMAT";
        if (e instanceof InterruptedException) return "CANCELLED";
        return "UNEXPECTED";
    }

    static boolean temporary(String code) {
        return code.matches(
                "TIMEOUT|NETWORK|DNS|HTTP_(408|429|500|502|503|504)|MCP_(UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED)");
    }
}

final class ColabHttp implements Transport {
    static final String ORIGIN = "https://colaboratory.googleapis.com";
    static final String API = ORIGIN + "/v1beta/";
    static final String MCP = ORIGIN + "/mcp";
    static final String PROFILE = "https://www.googleapis.com/oauth2/v3/userinfo";
    static final String BALANCE = "https://colab.research.google.com/tun/m/ccu-info?authuser=0";
    static final int MAX_IMAGE = 4 * 1024 * 1024;
    private volatile HttpsURLConnection active;

    static String digest(byte[] bytes) throws Exception {
        return hex(MessageDigest.getInstance("SHA-256").digest(bytes));
    }

    static String hex(byte[] hash) {
        String alphabet = "0123456789abcdef";
        StringBuilder out = new StringBuilder(hash.length * 2);
        for (byte b : hash)
            out.append(alphabet.charAt((b & 255) >>> 4)).append(alphabet.charAt(b & 15));
        return out.toString();
    }

    static void checkDestination(String url, boolean runtime) throws Stop {
        URI u;
        try {
            u = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw new Stop("URL");
        }
        String host = u.getHost();
        if (!"https".equals(u.getScheme())
                || host == null
                || u.getRawUserInfo() != null
                || u.getRawFragment() != null
                || (u.getPort() != -1 && u.getPort() != 443)
                || !u.equals(u.normalize())) throw new Stop("URL");
        if (runtime) {
            if (u.getRawQuery() != null
                    || !(host.endsWith(".colab.dev")
                            || host.endsWith(".googleusercontent.com")
                            || host.endsWith(".colab.google.com")
                            || host.equals("colab.research.google.com")
                            || host.endsWith(".colab.research.google.com")
                            || host.endsWith(".colaboratory.google.com")
                            || host.endsWith(".colab.googleapis.com")
                            || host.endsWith(".colaboratory.googleapis.com")))
                throw new Stop("PROXY_HOST");
        } else if (!(url.startsWith(API)
                || url.equals(MCP)
                || url.equals(PROFILE)
                || url.equals(BALANCE))) throw new Stop("URL");
    }

    @Override
    public void interrupt() {
        HttpsURLConnection connection = active;
        if (connection != null) new Thread(connection::disconnect, "stop-colab-http").start();
    }

    @Override
    public Reply send(
            String method, String url, String auth, boolean runtime, String data, int seconds)
            throws Exception {
        checkDestination(url, runtime);
        if (auth == null || auth.isEmpty() || auth.indexOf('\n') != -1 || auth.indexOf('\r') != -1)
            throw new Stop("NO_AUTH");
        if (runtime && !"GET".equals(method)) throw new Stop("METHOD");
        HttpsURLConnection c = (HttpsURLConnection) URI.create(url).toURL().openConnection();
        active = c;
        try {
            c.setInstanceFollowRedirects(false);
            c.setUseCaches(false);
            c.setConnectTimeout(Math.min(12000, seconds * 1000));
            c.setReadTimeout(seconds * 1000);
            c.setRequestMethod(method);
            c.setRequestProperty(
                    "Accept",
                    runtime
                            ? "*/*"
                            : url.equals(MCP)
                                    ? "application/json, text/event-stream"
                                    : "application/json");
            if (runtime) c.setRequestProperty("X-Colab-Runtime-Proxy-Token", auth);
            else c.setRequestProperty("Authorization", "Bearer " + auth);
            if (data != null) {
                byte[] payload = data.getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                c.setFixedLengthStreamingMode(payload.length);
                try (OutputStream out = c.getOutputStream()) {
                    out.write(payload);
                }
            }
            int status = c.getResponseCode();
            if (status == 400 && url.startsWith(API + "runtimes?") && method.equals("POST")) {
                try (InputStream in = c.getErrorStream()) {
                    if (in != null) {
                        JSONObject error =
                                new Reply(status, read(in, 65536)).json().optJSONObject("error");
                        if (error != null
                                && "FAILED_PRECONDITION".equals(error.optString("status"))) {
                            return new Reply(status, new byte[0], true);
                        }
                    }
                } catch (Exception ignored) {
                    /* Unknown refusal, do not try a different accelerator. */
                }
            }
            if (status < 200 || status >= 300) return new Reply(status, new byte[0]);
            try (InputStream in = c.getInputStream()) {
                return new Reply(status, read(in, runtime ? MAX_IMAGE : 1024 * 1024));
            }
        } finally {
            active = null;
            c.disconnect();
        }
    }

    static byte[] read(InputStream in, int limit) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] chunk = new byte[16384];
        int n;
        while ((n = in.read(chunk)) != -1) {
            if (bytes.size() + n > limit) throw new Stop("SIZE");
            bytes.write(chunk, 0, n);
        }
        return bytes.toByteArray();
    }
}
