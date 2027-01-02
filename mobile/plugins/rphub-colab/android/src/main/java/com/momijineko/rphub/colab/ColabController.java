package com.momijineko.rphub.colab;

import android.app.Application;
import android.content.Context;
import android.content.Intent;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/**
 * One process, one foreground service, one generation queue. UI state belongs to the main thread.
 */
final class ColabController {
    private static final ColabSession.Clock CLOCK =
            new ColabSession.Clock() {
                public long now() {
                    return SystemClock.elapsedRealtime();
                }

                public long wallTime() {
                    return System.currentTimeMillis();
                }

                public void pause(long millis) throws Exception {
                    Thread.sleep(millis);
                }
            };
    private static ColabController instance;

    static ColabController get(Context context) {
        if (instance == null)
            instance = new ColabController((Application) context.getApplicationContext());
        return instance;
    }

    private final Application app;
    private final ColabStore store;
    private final ColabAccountStore accounts;
    private ColabAccountStore.Saved saved;
    private String accountState = "none";
    private boolean checkedAccount;
    private String expectedOwner;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final LinkedHashMap<String, Job> jobs = new LinkedHashMap<>();
    private final ArrayBlockingQueue<Job> queue = new ArrayBlockingQueue<>(12);
    private static final Job END = new Job("", null, null);

    private static final class Job {
        final String id;
        final ImageRequest request;
        final PluginCall call;

        Job(String id, ImageRequest request, PluginCall call) {
            this.id = id;
            this.request = request;
            this.call = call;
        }
    }

    private String stage = "idle", error = "", gpu = "", generation = "";
    private boolean recovery, stopping;
    private int choice;
    private Runnable watcher;
    private ColabSession session;
    private ColabService service;
    private final Runnable phaseTimeout = () -> stop("TIME_LIMIT");
    private final Runnable sessionTimeout = () -> stop("TIME_LIMIT");
    private final Runnable choiceTimeout = () -> abandon("CHECK_EXPIRED");

    private ColabController(Application app) {
        this.app = app;
        store = new ColabStore(app);
        accounts = new ColabAccountStore(app);
        if (store.pending()) stage = "pending";
    }

    void attach(Runnable observer) {
        watcher = observer;
    }

    void detach(Runnable observer) {
        if (watcher != observer) return;
        watcher = null;
        if (inSetup()) abandon("CANCELLED");
        // A destroyed WebView cannot accept outstanding responses.
        clearJobs("CANCELLED");
    }

    private void set(String next) {
        stage = next;
        if (watcher != null) watcher.run();
        if (service != null) service.progress(stage, gpu);
    }

    boolean awaitingAuth() {
        return "auth".equals(stage);
    }

    boolean awaitingChoice() {
        return "choose".equals(stage);
    }

    private boolean inSetup() {
        return session == null ? awaitingAuth() : service == null && !"start".equals(stage);
    }

    private boolean available() {
        return !stopping
                && ("ready".equals(stage) || "draw".equals(stage) || "fetch".equals(stage));
    }

    JSObject status() {
        JSObject data = new JSObject();
        data.put("stage", stopping && !"release".equals(stage) ? "stopping" : stage);
        data.put("gpu", gpu);
        data.put("account", accountState);
        data.put("error", error);
        data.put("active", session != null || awaitingAuth());
        data.put(
                "canRelease",
                session != null
                        && !recovery
                        && !stopping
                        && !"release".equals(stage)
                        && !inSetup());
        data.put("session", available() ? generation : "");
        data.put("count", jobs.size());
        return data;
    }

    private void accountChanged(String next) {
        accountState = next;
        if (watcher != null) watcher.run();
    }

    // Once per process. This branch can only look up an existing grant. It has no resolution UI,
    // runtime API or access to the GPU launch path.
    void restoreAccount() {
        if (checkedAccount || session != null || awaitingAuth()) return;
        checkedAccount = true;
        if (!accounts.exists()) return;
        accountChanged("restoring");
        worker.execute(
                () -> {
                    ColabAccountStore.Saved previous;
                    try {
                        previous = accounts.read();
                    } catch (Exception ignored) {
                        main.post(() -> accountChanged("storageError"));
                        return;
                    }
                    boolean linked;
                    try {
                        ColabIdentity.silent(app, previous.email);
                        linked = true;
                    } catch (Exception ignored) {
                        linked = false;
                    }
                    String next = linked ? "linked" : "reauthorize";
                    main.post(
                            () -> {
                                saved = previous;
                                accountChanged(next);
                            });
                });
    }

    private boolean updatingAccount() {
        return "restoring".equals(accountState) || "forgetting".equals(accountState);
    }

    void forgetAccount(PluginCall call) {
        if (updatingAccount() || session != null || awaitingAuth() || store.pending()) {
            reject(call, "BUSY");
            return;
        }
        checkedAccount = true;
        accountChanged("forgetting");
        worker.execute(
                () -> {
                    boolean removed;
                    try {
                        accounts.clear();
                        removed = true;
                    } catch (Exception ignored) {
                        removed = false;
                    }
                    String next = removed ? "none" : "storageError";
                    main.post(
                            () -> {
                                saved = null;
                                error = "";
                                accountChanged(next);
                                call.resolve(status());
                            });
                });
    }

    private void remember(ColabSession.Ready account) {
        checkedAccount = true;
        if (saved != null
                && saved.email.equals(account.email)
                && saved.owner.equals(account.owner)) {
            accountChanged("linked");
            return;
        }
        try {
            ColabAccountStore.Saved next =
                    new ColabAccountStore.Saved(account.email, account.owner);
            saved = next;
            accountChanged("linked");
            worker.execute(
                    () -> {
                        try {
                            accounts.write(next);
                        } catch (Exception failure) {
                            // Never silently fall back to a previously selected account.
                            try {
                                accounts.clear();
                            } catch (Exception ignored) {
                            }
                            main.post(
                                    () -> {
                                        if (saved != next || updatingAccount()) return;
                                        saved = null;
                                        accountChanged("storageError");
                                    });
                        }
                    });
        } catch (Stop failure) {
            saved = null;
            accountChanged("storageError");
        }
    }

    String selectAccount(boolean switchAccount) {
        ColabAccountStore.Saved hint = switchAccount ? null : saved;
        expectedOwner = hint == null ? null : hint.owner;
        return hint == null ? null : hint.email;
    }

    boolean begin(boolean recover) {
        if (updatingAccount() || session != null || awaitingAuth() || recover != store.pending())
            return false;
        recovery = recover;
        stopping = false;
        error = gpu = "";
        set("auth");
        return true;
    }

    void abandon(String code) {
        if (!inSetup()) return;
        if (session != null) {
            session.cancel(code);
            // Account checks may still be finishing. No create is possible before confirmation.
        }
        finish(code);
    }

    void authorized(String token, Consumer<ColabSession.Ready> confirm) {
        if (!awaitingAuth()) return;
        Output output = new Output();
        ColabSession current =
                new ColabSession(
                        new ColabHttp(),
                        store,
                        output,
                        CLOCK,
                        token,
                        (email, expired) -> ColabIdentity.renew(app, email, expired));
        session = output.source = current;
        if (recovery) {
            launch(0);
            return;
        }
        String expected = expectedOwner;
        set("account");
        worker.execute(
                () -> {
                    try {
                        ColabSession.Ready ready = current.prepare(expected);
                        main.post(
                                () -> {
                                    if (session != current) return;
                                    remember(ready);
                                    set("choose");
                                    main.postDelayed(choiceTimeout, 300_000);
                                    confirm.accept(ready);
                                });
                    } catch (Exception e) {
                        String code = Stop.reason(e);
                        main.post(
                                () -> {
                                    if (session == current) finish(code);
                                });
                    }
                });
    }

    void launch(int selected) {
        if (session == null || !(recovery ? awaitingAuth() : awaitingChoice())) return;
        main.removeCallbacks(choiceTimeout);
        choice = selected;
        generation = UUID.randomUUID().toString();
        set("start");
        try {
            ContextCompat.startForegroundService(app, new Intent(app, ColabService.class));
        } catch (Exception e) {
            finish("START_SERVICE");
        }
    }

    void serviceFailed() {
        if ("start".equals(stage)) finish("FOREGROUND");
    }

    private static String asset(Context context, String name) throws Exception {
        try (InputStream in = context.getAssets().open("rphub_colab/" + name)) {
            return new String(ColabHttp.read(in, 128 * 1024), StandardCharsets.UTF_8);
        }
    }

    void started(ColabService owner) {
        if (!"start".equals(stage) || session == null) {
            owner.complete();
            return;
        }
        service = owner;
        ColabSession current = session;
        boolean recover = recovery;
        int selected = choice;
        if (!recover) {
            main.postDelayed(phaseTimeout, ColabSession.WORK_SECONDS * 1000L);
            main.postDelayed(sessionTimeout, ColabSession.SESSION_MS);
        }
        worker.execute(
                () -> {
                    String failure = "";
                    try {
                        ColabSession.Result result =
                                recover
                                        ? current.recover()
                                        : current.run(
                                                asset(app, "generate.py"),
                                                asset(app, "model.json").trim(),
                                                selected);
                        failure =
                                result.cleanupError.isEmpty() ? result.error : result.cleanupError;
                    } catch (Exception e) {
                        failure = Stop.reason(e);
                    }
                    String code = failure;
                    main.post(
                            () -> {
                                if (session == current) finish(code);
                            });
                });
    }

    void submit(PluginCall call) {
        String id = call.getString("requestId", "");
        if (!available() || !generation.equals(call.getString("session"))) {
            reject(call, "NOT_READY");
            return;
        }
        if (!id.matches("[A-Za-z0-9_-]{1,64}") || jobs.containsKey(id)) {
            reject(call, "BAD_INPUT");
            return;
        }
        if (jobs.size() >= 12) {
            reject(call, "QUEUE_FULL");
            return;
        }
        try {
            ImageRequest request =
                    new ImageRequest(
                            call.getString("prompt", ""),
                            call.getString("negative", ""),
                            call.getString("size", ""),
                            call.getData().optLong("seed", -1L));
            Job job = new Job(id, request, call);
            jobs.put(id, job);
            queue.add(job);
            set(stage);
        } catch (Stop e) {
            reject(call, e.code);
        }
    }

    void cancel(String id, String expected) {
        if (!generation.equals(expected)) return;
        Job job = jobs.remove(id);
        if (job != null) {
            // A draw already sent to Colab may still finish. Do not replay it or cancel sibling
            // jobs.
            queue.remove(job);
            reject(job.call, "CANCELLED");
            set(stage);
        }
    }

    void stop(String code) {
        if (session == null || recovery || stopping || "release".equals(stage)) return;
        if (inSetup()) {
            abandon(code);
            return;
        }
        stopping = true;
        session.cancel(code);
        clearJobs(code);
        queue.offer(END);
        set(stage);
    }

    private void clearJobs(String code) {
        // Detaching the WebView must not remove a queued END while the worker is winding down.
        for (Job job : jobs.values()) {
            queue.remove(job);
            reject(job.call, code);
        }
        jobs.clear();
    }

    static void reject(PluginCall call, String code) {
        call.reject(code, code);
    }

    private void finish(String code) {
        main.removeCallbacks(phaseTimeout);
        main.removeCallbacks(sessionTimeout);
        main.removeCallbacks(choiceTimeout);
        queue.clear();
        clearJobs(code.isEmpty() ? "NOT_READY" : code);
        boolean released =
                session != null
                        && ("CONFIRMED".equals(session.result.release)
                                || "ABSENT".equals(session.result.release));
        if (session != null) session.forget();
        session = null;
        if (saved != null
                && ("HTTP_401".equals(code)
                        || "NO_TOKEN".equals(code)
                        || "ACCOUNT_CHANGED".equals(code))) {
            accountState = "reauthorize";
        }
        expectedOwner = null;
        error = "CANCELLED".equals(code) ? "" : code;
        generation = gpu = "";
        stopping = false;
        if (service != null) {
            service.complete();
            service = null;
        }
        set(store.pending() ? "pending" : released ? "released" : "idle");
    }

    private final class Output implements ColabSession.Listener {
        ColabSession source;
        private Job active;

        @Override
        public void changed(String phase) {
            String label = source.gpu;
            main.post(
                    () -> {
                        if (session != source || "done".equals(phase)) return;
                        if ("ready".equals(phase) || "release".equals(phase))
                            main.removeCallbacks(phaseTimeout);
                        if ("draw".equals(phase))
                            main.postDelayed(phaseTimeout, ColabSession.DRAW_MS);
                        gpu = label;
                        set(phase);
                    });
        }

        @Override
        public ImageRequest next(long ms) throws Exception {
            active = queue.poll(Math.max(ms, 0), TimeUnit.MILLISECONDS);
            return active == null ? null : active.request;
        }

        @Override
        public void received(ImageRequest request, byte[] png) throws Exception {
            ColabStore.validatePng(png, request);
            String base64 = Base64.encodeToString(png, Base64.NO_WRAP);
            Job completed = active;
            active = null;
            main.post(
                    () -> {
                        if (session != source || jobs.get(completed.id) != completed) return;
                        jobs.remove(completed.id);
                        JSObject result = new JSObject();
                        result.put("png", base64);
                        result.put("width", request.width);
                        result.put("height", request.height);
                        completed.call.resolve(result);
                        set(stage);
                    });
        }
    }
}
