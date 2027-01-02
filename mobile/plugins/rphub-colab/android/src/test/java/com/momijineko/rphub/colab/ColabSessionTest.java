package com.momijineko.rphub.colab;

import static com.momijineko.rphub.colab.ColabHttp.*;

import static org.junit.Assert.*;

import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.util.Arrays;

public class ColabSessionTest {
    private final Fixture f = new Fixture();

    private void released(ColabSession.Result result) {
        assertEquals("CONFIRMED", result.release);
        assertEquals("", result.cleanupError);
        assertNull(f.raw);
        assertTrue(f.deletes >= 1);
        assertFalse(f.exists);
        assertTrue(f.completions >= 1 && f.lists >= 2);
        assertEquals(1, f.creates);
    }

    @Test
    public void preflightNeverCreates() throws Exception {
        ColabSession.Ready r = f.init().prepare();
        assertEquals("tester@example.invalid", r.email);
        assertEquals(176.38, r.balance, 0.0001);
        assertEquals(0, f.creates);
        assertEquals(0, f.deletes);
        assertNull(f.raw);
        assertEquals(Arrays.asList("account", "balance", "spec", "mcp"), f.stages);
    }

    @Test
    public void preflightFailuresAndExpiryAreFree() throws Exception {
        f.noT4 = true;
        assertEquals("NO_GPU", assertThrows(Stop.class, () -> f.init().prepare()).code);
        f.noT4 = false;
        f.zero = true;
        assertEquals("ZERO_BALANCE", assertThrows(Stop.class, () -> f.init().prepare()).code);
        f.zero = false;
        f.noMcp = true;
        assertEquals("NO_EXECUTE", assertThrows(Stop.class, () -> f.init().prepare()).code);
        f.noMcp = false;
        f.init().prepare();
        f.time += 300001;
        assertEquals("CHECK_EXPIRED", f.trial.run("pass", "{}", 0).error);
        assertEquals(0, f.creates);
        assertEquals(0, f.deletes);
        assertNull(f.raw);
    }

    @Test
    public void happyPathUsesOneT4ThenVerifiesDeletion() throws Exception {
        ColabSession.Result r = f.run();
        assertEquals("", r.error);
        released(r);
        assertArrayEquals(f.png, f.received);
        assertEquals("T4", f.assigned);
        assertEquals(5, f.executed.size());
        assertEquals(2, f.ops);
        assertEquals(1, f.deletes);
        assertEquals(
                Arrays.asList(
                        "account",
                        "balance",
                        "spec",
                        "mcp",
                        "create",
                        "boot",
                        "transfer",
                        "download",
                        "verify",
                        "load",
                        "ready",
                        "draw",
                        "fetch",
                        "ready",
                        "release",
                        "done"),
                f.stages);
        assertEquals(
                "ALREADY_USED", assertThrows(Stop.class, () -> f.trial.run("pass", "{}", 0)).code);
    }

    @Test
    public void failuresAtEveryRemoteStageStopAndRelease() throws Exception {
        for (String stage : new String[] {"boot", "download", "verify", "load", "draw"}) {
            Fixture other = new Fixture();
            other.breakAt = stage;
            ColabSession.Result r = other.run();
            assertEquals("PY_ValueError", r.error);
            assertEquals(stage, r.at);
            assertNull(other.received);
            assertEquals(1, other.deletes);
            assertFalse(other.exists);
            assertNull(other.raw);
        }
    }

    @Test
    public void sameExecutionIdAndPayloadForLostResponse() throws Exception {
        f.fault = "transient";
        ColabSession.Result r = f.run();
        released(r);
        assertNotNull(f.received);
        assertEquals(2, f.retryCount);
    }

    @Test
    public void refreshedProxyTokenCanRecover() throws Exception {
        f.fault = "refresh";
        ColabSession.Result r = f.run();
        released(r);
        assertNotNull(f.received);
        assertEquals(2, f.fileCalls);
    }

    @Test
    public void badProbeStopsBeforeModelDownload() throws Exception {
        f.fault = "badProbe";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("FILE_DIGEST", r.error);
        assertFalse(f.stages.contains("download"));
        assertNull(f.received);
    }

    @Test
    public void corruptModelDoesNotRunInference() throws Exception {
        f.fault = "corrupt";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("MODEL_DIGEST", r.error);
        assertFalse(f.stages.contains("load"));
        assertFalse(f.stages.contains("draw"));
    }

    @Test
    public void corruptPngIsNeverAccepted() throws Exception {
        f.fault = "digest";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("FILE_DIGEST", r.error);
        assertNull(f.received);
    }

    @Test
    public void decodeFailureAlsoReleases() throws Exception {
        f.fault = "decode";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("PNG_DECODE", r.error);
        assertNull(f.received);
    }

    @Test
    public void wrongProxyHostFailsBeforeDownload() throws Exception {
        f.proxy = "https://colab.dev.notgoogle.invalid/";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("PROXY_HOST", r.error);
        assertFalse(f.stages.contains("download"));
    }

    @Test
    public void allowOnlyHttpsAndExpectedOrigins() throws Exception {
        checkDestination("https://a.prod.colab.dev/files/content/abc.png", true);
        checkDestination("https://a.colab.googleusercontent.com/files/content/abc.png", true);
        for (String url :
                new String[] {
                    "https://google.com/path",
                    "http://x.colab.dev/x",
                    "https://x.colab.dev@elsewhere.invalid/",
                    "https://x.colab.dev:444/a",
                    "https://x.colab.dev/?token=q",
                    "https://x.colab.dev/a/../secret",
                    "https://a.colab.dev/dir#frag"
                }) {
            assertThrows(Stop.class, () -> checkDestination(url, true));
            assertThrows(Stop.class, () -> checkDestination(url, false));
        }
    }

    @Test
    public void cancellingAtAnyStageCleansUp() throws Exception {
        for (String stage :
                new String[] {"boot", "transfer", "download", "verify", "load", "draw", "fetch"}) {
            Fixture fake = new Fixture();
            fake.cancelAt = stage;
            ColabSession.Result r = fake.run();
            assertEquals("CANCELLED", r.error);
            assertEquals("CONFIRMED", r.release);
            assertEquals(1, fake.deletes);
            assertFalse(fake.exists);
            assertNull(fake.received);
        }
    }

    @Test
    public void cancellationBeforeCreateIsFree() throws Exception {
        f.cancelAt = "create";
        ColabSession.Result r = f.run();
        assertEquals("CANCELLED", r.error);
        assertEquals(0, f.creates);
        assertEquals(0, f.deletes);
        assertNull(f.raw);
    }

    @Test
    public void cancellationDuringAllocationWaitsForOperation() throws Exception {
        f.fault = "cancelCreate";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("CANCELLED", r.error);
        assertEquals(2, f.ops);
        assertFalse(f.stages.contains("boot"));
    }

    @Test
    public void cancellationCannotInterruptRelease() throws Exception {
        f.cancelAt = "release";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("", r.error);
        assertEquals(0, f.interrupts);
    }

    @Test
    public void timeLimitAlwaysReleases() throws Exception {
        f.fault = "timeout";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("TIME_LIMIT", r.error);
        assertNull(f.received);
    }

    @Test
    public void conflictAndDeniedRequestsNeverDelete() throws Exception {
        for (String failure : new String[] {"conflict", "opConflict", "denied"}) {
            Fixture fake = new Fixture();
            fake.fault = failure;
            ColabSession.Result r = fake.run();
            assertEquals("NOT_CREATED", r.release);
            assertEquals(0, fake.deletes);
            assertNull(fake.raw);
        }
    }

    @Test
    public void persistentJournalIsRequiredToCreate() throws Exception {
        f.fault = "storage";
        ColabSession.Result r = f.run();
        assertNull(f.received);
        assertEquals(0, f.creates);
        assertNull(f.raw);
    }

    @Test
    public void lostCreateResponseDoesNotReplayAndDeletesIfFound() throws Exception {
        f.fault = "lostCreate";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("NETWORK", r.error);
        assertNull(f.received);
    }

    @Test
    public void delayedAllocationRecoveredWithOriginalAccount() throws Exception {
        f.fault = "delayed";
        ColabSession.Result r = f.run();
        assertEquals("PENDING", r.release);
        assertEquals("OP_PENDING", r.cleanupError);
        assertNotNull(f.raw);
        assertEquals(0, f.deletes);
        f.fault = "";
        released(f.init().recover());
        assertEquals(1, f.creates);
    }

    @Test
    public void unknownCreateMustNotReportConfirmed() throws Exception {
        f.fault = "noResponse";
        ColabSession.Result r = f.run();
        assertEquals("PENDING", r.release);
        assertEquals("CREATE_UNCERTAIN", r.cleanupError);
        assertNotNull(f.raw);
        f.time += 130000;
        assertEquals("ABSENT", f.init().recover().release);
        assertNull(f.raw);
        assertEquals(0, f.deletes);
        assertEquals(1, f.creates);
    }

    @Test
    public void listLagKeepsChecking() throws Exception {
        f.fault = "listLag";
        released(f.run());
        assertTrue(f.lists >= 4);
        assertEquals(1, f.deletes);
    }

    @Test
    public void staleListBlocksAnotherTrial() throws Exception {
        f.fault = "staleList";
        ColabSession.Result r = f.run();
        assertEquals("PENDING", r.release);
        assertEquals("STILL_VISIBLE", r.cleanupError);
        assertNotNull(f.raw);
        assertEquals("PENDING_RELEASE", assertThrows(Stop.class, () -> f.init().prepare()).code);
        f.fault = "";
        released(f.init().recover());
        assertEquals(1, f.creates);
    }

    @Test
    public void transientDeleteFailureRetriesOnlyDelete() throws Exception {
        f.fault = "retryRelease";
        released(f.run());
        assertEquals(2, f.deletes);
    }

    @Test
    public void failedReleaseNeedsSameAccountAndPreservesPng() throws Exception {
        f.fault = "failedRelease";
        ColabSession.Result r = f.run();
        assertNotNull(f.received);
        assertEquals("PENDING", r.release);
        assertEquals("HTTP_403", r.cleanupError);
        String saved = f.raw;
        assertNotNull(saved);
        assertTrue(f.exists);
        f.fault = "";
        f.subject = "second-user";
        assertEquals("WRONG_ACCOUNT", f.init().recover().error);
        assertEquals(saved, f.raw);
        assertTrue(f.exists);
        assertEquals(1, f.deletes);
        f.subject = Fixture.PRINCIPAL;
        released(f.init().recover());
        assertEquals(2, f.deletes);
        assertEquals(1, f.creates);
    }

    @Test
    public void rejectInvalidLocalIdentifiers() throws Exception {
        assertThrows(
                Stop.class, () -> new ColabSession.Ticket("runtimes/existing", "x", 100, null));
        f.fault = "failedRelease";
        f.run();
        JSONObject t = new JSONObject(f.raw);
        assertThrows(
                Stop.class,
                () ->
                        ColabSession.Ticket.parse(
                                t.put("operation", "operations/../runtimes/x").toString()));
        assertThrows(
                Stop.class,
                () ->
                        ColabSession.Ticket.parse(
                                t.put("operation", "").put("id", "foreign").toString()));
    }

    @Test
    public void responseSizesBounded() throws Exception {
        assertEquals(4, read(new ByteArrayInputStream(new byte[4]), 4).length);
        assertEquals(
                "SIZE",
                assertThrows(Stop.class, () -> read(new ByteArrayInputStream(new byte[5]), 4))
                        .code);
    }

    @Test
    public void mcpRejectsUnrelatedOutputAndRedactsErrors() throws Exception {
        String t =
                "{\"id\":1,\"result\":{\"structuredContent\":{\"session\":\"a\",\"executionId\":\"b\",\"stdout\":\"RPH_RESULT={\\\"stage\\\":\\\"load\\\",\\\"ok\\\":true}\"}}}";
        assertTrue(ColabMcp.parse(t, "load", "a", "b").getBoolean("ok"));
        assertEquals(
                "MCP_SESSION",
                assertThrows(Stop.class, () -> ColabMcp.parse(t, "load", "c", "b")).code);
        assertEquals(
                "MCP_EXEC_ID",
                assertThrows(Stop.class, () -> ColabMcp.parse(t, "load", "a", "d")).code);
        assertEquals(
                "MCP_STAGE",
                assertThrows(Stop.class, () -> ColabMcp.parse(t, "draw", "a", "b")).code);
        String sensitive =
                "{\"id\":1,\"result\":{\"structuredContent\":{\"executionError\":{\"name\":\"private-address\"}}}}";
        assertEquals(
                "PY_ERROR",
                assertThrows(Stop.class, () -> ColabMcp.parse(sensitive, "load", "a", "b")).code);
    }

    @Test
    public void warmRuntimeDrawsTwiceAndExpiresIdle() throws Exception {
        f.requests = 2;
        released(f.run());
        assertEquals(2, f.images.size());
        assertNotEquals(f.images.get(0).id, f.images.get(1).id);
        assertEquals(2, f.fileCalls);
        assertEquals(6, f.executed.size());
        assertEquals(1, java.util.Collections.frequency(f.stages, "download"));
        assertEquals(1, java.util.Collections.frequency(f.stages, "load"));
    }

    @Test
    public void eligibleModelsStableOrderAndT4Last() throws Exception {
        f.models = new String[] {"T4", "G4", "H100", "A100", "L4", "G4"};
        f.denials = 4;
        assertEquals("CONFIRMED", f.run().release);
        assertEquals(Arrays.asList("L4", "A100", "G4", "H100", "T4"), f.attempts);
        assertEquals(1, f.deletes);
        assertNotNull(f.received);
    }

    @Test
    public void manualDoesNotFallBack() throws Exception {
        f.models = new String[] {"T4", "A100", "L4"};
        f.selected = 2;
        f.denials = 1;
        assertEquals("NO_CAPACITY_OR_QUOTA", f.run().error);
        assertEquals(Arrays.asList("A100"), f.attempts);
        assertNull(f.raw);
    }

    @Test
    public void refusedPreconditionCanFallBack() throws Exception {
        f.models = new String[] {"T4", "A100", "L4"};
        f.denials = 1;
        f.fault = "precondition";
        assertEquals("CONFIRMED", f.run().release);
        assertEquals(Arrays.asList("L4", "A100"), f.attempts);
        assertEquals(1, f.deletes);
    }

    @Test
    public void ambiguityAndRateLimitsMustNotFallBack() throws Exception {
        for (String fault :
                new String[] {
                    "quota",
                    "noResponse",
                    "lostCreate",
                    "conflict",
                    "delayed",
                    "opConflict",
                    "partialDenial"
                }) {
            Fixture fake = new Fixture();
            fake.models = new String[] {"G4", "T4", "A100", "L4"};
            fake.fault = fault;
            fake.run();
            assertEquals(Arrays.asList("L4"), fake.attempts);
        }
    }

    @Test
    public void neverSelectsCpuTpuIneligibleOrDuplicates() throws Exception {
        org.json.JSONArray specs = new org.json.JSONArray();
        for (String type : new String[] {"VARIANT_CPU", "VARIANT_TPU", "VARIANT_GPU"}) {
            for (String shape : new String[] {"SHAPE_HIGHMEM", "SHAPE_STANDARD"}) {
                JSONObject key =
                        new JSONObject()
                                .put("variant", type)
                                .put("shape", shape)
                                .put("accelerator", type);
                specs.put(new JSONObject().put("key", key).put("eligible", true));
            }
        }
        specs.put(
                new JSONObject()
                        .put("eligible", false)
                        .put(
                                "key",
                                new JSONObject()
                                        .put("variant", "VARIANT_GPU")
                                        .put("accelerator", "L4")
                                        .put("shape", "SHAPE_STANDARD")));
        java.util.List<Gpu> order = Gpu.eligible(new JSONObject().put("runtimeSpecs", specs));
        assertEquals(1, order.size());
        assertEquals("VARIANT_GPU", order.get(0).accelerator);
        assertEquals("SHAPE_STANDARD", order.get(0).shape);
    }

    @Test
    public void promptIsEncodedDataOnly() throws Exception {
        String prompt = "海边')\nprint('not code')\n# 😄";
        ImageRequest r = new ImageRequest(prompt, "negative", "640x960", 4294967295L);
        String command = r.command();
        assertTrue(command.matches("rph_run\\('draw', '[a-f0-9]+'\\)"));
        String data = command.split("'")[3];
        byte[] bytes = new byte[data.length() / 2];
        for (int i = 0; i < bytes.length; i++)
            bytes[i] = (byte) Integer.parseInt(data.substring(i * 2, i * 2 + 2), 16);
        JSONObject json =
                new JSONObject(new String(bytes, java.nio.charset.StandardCharsets.UTF_8));
        assertEquals(prompt, json.getString("prompt"));
        assertEquals("negative", json.getString("negative"));
        assertEquals(4294967295L, json.getLong("seed"));
        assertEquals(640, json.getInt("width"));
        assertThrows(Stop.class, () -> new ImageRequest("a", "", "10240x10240", 0));
        assertThrows(Stop.class, () -> new ImageRequest("a", "", "768x768", -1));
        assertThrows(Stop.class, () -> new ImageRequest("", "", "768x768", 0));
    }

    @Test
    public void missingPreferredModelsUseEligibleOrderWithoutInventingT4() throws Exception {
        f.models = new String[] {"G4", "H100", "G4", "P100"};
        f.denials = 2;
        assertEquals("CONFIRMED", f.run().release);
        assertEquals(Arrays.asList("G4", "H100", "P100"), f.attempts);
        assertEquals(1, f.deletes);
    }

    @Test
    public void allUnavailableMakesOneAttemptEachAndLeavesNothingRunning() throws Exception {
        f.models = new String[] {"T4", "H100", "L4", "A100", "H100"};
        f.denials = 4;
        ColabSession.Result r = f.run();
        assertEquals("NO_CAPACITY_OR_QUOTA", r.error);
        assertEquals(Arrays.asList("L4", "A100", "H100", "T4"), f.attempts);
        assertEquals(0, f.deletes);
        assertNull(f.raw);
        assertFalse(f.exists);
    }

    @Test
    public void wrongGpuAfterSuccessfulCreateIsReleasedWithoutRunning() throws Exception {
        f.fault = "wrongGpu";
        ColabSession.Result r = f.run();
        assertEquals("WRONG_SPEC", r.error);
        released(r);
        assertTrue(f.executed.isEmpty());
    }

    @Test
    public void uncertainAllocationRequiresNameAndGpuMatch() throws Exception {
        for (String fault : new String[] {"wrongName", "unverifiedGpu"}) {
            Fixture fake = new Fixture();
            fake.fault = fault;
            ColabSession.Result r = fake.run();
            assertEquals("PENDING", r.release);
            assertNotNull(fake.raw);
            assertEquals(0, fake.deletes);
            assertTrue(fake.executed.isEmpty());
            assertTrue(fake.exists);
            assertEquals(
                    fault.equals("wrongName") ? "WRONG_RUNTIME" : "WRONG_SPEC", r.cleanupError);
        }
    }

    @Test
    public void drawHasIndependentTimeLimit() throws Exception {
        f.fault = "slowDraw";
        ColabSession.Result r = f.run();
        released(r);
        assertEquals("TIME_LIMIT", r.error);
        assertNull(f.received);
        assertEquals(0, f.fileCalls);
    }

    @Test
    public void restoredIdentityMustMatchBeforeCheckingBalanceOrAllocating() throws Exception {
        String owner = f.init().prepare().owner;
        f.subject = "new-principal";
        f.stages.clear();
        assertEquals(
                "ACCOUNT_CHANGED", assertThrows(Stop.class, () -> f.init().prepare(owner)).code);
        assertEquals(Arrays.asList("account"), f.stages);
        assertEquals(0, f.creates);
        f.subject = Fixture.PRINCIPAL;
        assertEquals(owner, f.init().prepare(owner).owner);
    }

    // Inject an expired Google grant without changing the runtime proxy's authentication.
    private ColabSession.Result expired(boolean differentAccount, boolean atDelete)
            throws Exception {
        String renewed = "test-renewed";
        int[] renewals = {0};
        Transport transport =
                new Transport() {
                    boolean expired;

                    public Reply send(
                            String method,
                            String url,
                            String auth,
                            boolean runtime,
                            String data,
                            int seconds)
                            throws Exception {
                        if (!runtime
                                && Fixture.OAUTH.equals(auth)
                                && f.exists
                                && (expired
                                        || (atDelete
                                                ? method.equals("DELETE")
                                                : url.equals(MCP)))) {
                            expired = true;
                            return new Reply(401, new byte[0]);
                        }
                        if (renewed.equals(auth)) {
                            assertFalse(runtime);
                            assertFalse(url.startsWith(API + "runtimes?"));
                            if (differentAccount) {
                                assertEquals(PROFILE, url);
                                return new Reply(
                                        200,
                                        new JSONObject()
                                                .put("sub", "not-the-user")
                                                .toString()
                                                .getBytes(java.nio.charset.StandardCharsets.UTF_8));
                            }
                            auth = Fixture.OAUTH;
                        }
                        return f.send(method, url, auth, runtime, data, seconds);
                    }

                    public void interrupt() {
                        f.interrupt();
                    }
                };
        f.trial =
                new ColabSession(
                        transport,
                        f,
                        f,
                        f,
                        Fixture.OAUTH,
                        (email, old) -> {
                            assertEquals("tester@example.invalid", email);
                            assertEquals(Fixture.OAUTH, old);
                            renewals[0]++;
                            return renewed;
                        });
        f.trial.prepare();
        f.userGesture = true;
        ColabSession.Result result = f.trial.run("pass", "{}", 0);
        assertEquals(1, renewals[0]);
        return result;
    }

    @Test
    public void cachedGrantExpiringMidSessionResumesWithoutDuplicateGpu() throws Exception {
        ColabSession.Result r = expired(false, false);
        released(r);
        assertEquals("", r.error);
        assertArrayEquals(f.png, f.received);
    }

    @Test
    public void expiredGrantCanBeRenewedForRelease() throws Exception {
        ColabSession.Result r = expired(false, true);
        released(r);
        assertEquals("", r.error);
        assertEquals(1, f.deletes);
    }

    @Test
    public void incorrectAccountOnRenewalCannotUseOrDeleteOriginalRuntime() throws Exception {
        ColabSession.Result r = expired(true, false);
        assertEquals("ACCOUNT_CHANGED", r.error);
        assertEquals("PENDING", r.release);
        assertEquals(0, f.deletes);
        assertEquals(1, f.creates);
        assertTrue(f.executed.isEmpty());
        assertNotNull(f.raw);
        released(f.init().recover());
    }
}
