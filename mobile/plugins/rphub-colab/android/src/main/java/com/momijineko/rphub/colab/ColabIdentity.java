package com.momijineko.rphub.colab;

import android.accounts.Account;
import android.content.Context;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.Scope;
import com.google.android.gms.tasks.Tasks;

import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/** Silent calls never launch a resolution, create a session or request offline access. */
final class ColabIdentity {
    private static final String SCOPE = "https://www.googleapis.com/auth/colaboratory";
    private static final String EMAIL = "https://www.googleapis.com/auth/userinfo.email";

    static AuthorizationRequest request(String email) {
        AuthorizationRequest.Builder builder =
                AuthorizationRequest.builder()
                        .setRequestedScopes(
                                Arrays.asList(
                                        new Scope("openid"), new Scope(EMAIL), new Scope(SCOPE)))
                        .setOptOutIncludingGrantedScopes(true);
        if (email == null) builder.setPrompt(AuthorizationRequest.Prompt.SELECT_ACCOUNT);
        else builder.setAccount(new Account(email, "com.google"));
        return builder.build();
    }

    static String token(AuthorizationResult grant) throws Stop {
        if (grant == null
                || grant.hasResolution()
                || grant.getAccessToken() == null
                || grant.getAccessToken().isEmpty()) throw new Stop("NO_TOKEN");
        if (grant.getGrantedScopes() == null || !grant.getGrantedScopes().contains(SCOPE)) {
            throw new Stop("SCOPE_MISSING");
        }
        return grant.getAccessToken();
    }

    // Worker only. Explicit account selection or consent is always a separate user action.
    static String silent(Context app, String email) throws Exception {
        if (email == null || !email.contains("@")) throw new Stop("NO_TOKEN");
        return token(
                Tasks.await(
                        Identity.getAuthorizationClient(app).authorize(request(email)),
                        12,
                        TimeUnit.SECONDS));
    }

    static String renew(Context app, String email, String expired) throws Exception {
        Tasks.await(
                Identity.getAuthorizationClient(app)
                        .clearToken(ClearTokenRequest.builder().setToken(expired).build()),
                8,
                TimeUnit.SECONDS);
        return silent(app, email);
    }
}
