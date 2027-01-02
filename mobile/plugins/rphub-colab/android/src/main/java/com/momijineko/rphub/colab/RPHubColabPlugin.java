package com.momijineko.rphub.colab;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.common.api.ApiException;

import java.util.Locale;

@CapacitorPlugin(name = "RPHubColab")
public final class RPHubColabPlugin extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private ColabController controller;
    private ActivityResultLauncher<IntentSenderRequest> launcher;
    private AlertDialog dialog;
    private boolean destroyed;
    private final Runnable observer =
            () -> {
                if (destroyed) return;
                if (dialog != null && !controller.awaitingChoice()) dialog.dismiss();
                notifyListeners("status", controller.status());
            };

    @Override
    public void load() {
        controller = ColabController.get(getContext());
        controller.attach(observer);
        launcher =
                bridge.registerForActivityResult(
                        new ActivityResultContracts.StartIntentSenderForResult(),
                        result -> {
                            if (destroyed || !controller.awaitingAuth()) return;
                            if (result.getData() == null) {
                                controller.abandon("CANCELLED");
                                return;
                            }
                            try {
                                AuthorizationResult grant =
                                        Identity.getAuthorizationClient(getActivity())
                                                .getAuthorizationResultFromIntent(result.getData());
                                if (result.getResultCode() != Activity.RESULT_OK) {
                                    controller.abandon("CANCELLED");
                                    return;
                                }
                                accept(grant);
                            } catch (Exception e) {
                                authError(e);
                            }
                        });
    }

    // Capacitor's modern bridge admits main-frame messages only. Do not opt in to legacy iframe
    // access.
    private boolean localPage() {
        if (destroyed
                || getActivity().isFinishing()
                || getActivity().isDestroyed()
                || bridge.getConfig().isUsingLegacyBridge()
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
            return false;
        String current = bridge.getWebView().getUrl();
        if (current == null) return false;
        Uri page = Uri.parse(current);
        return "https".equals(page.getScheme())
                && "localhost".equals(page.getAuthority())
                && ("/".equals(page.getPath()) || "/index.html".equals(page.getPath()));
    }

    private void invoke(PluginCall call, Runnable action) {
        main.post(
                () -> {
                    if (!localPage()) {
                        ColabController.reject(call, "WEBVIEW");
                        return;
                    }
                    action.run();
                });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        invoke(
                call,
                () -> {
                    controller.restoreAccount();
                    call.resolve(controller.status());
                });
    }

    @PluginMethod
    public void forgetAccount(PluginCall call) {
        invoke(call, () -> controller.forgetAccount(call));
    }

    @PluginMethod
    public void connect(PluginCall call) {
        invoke(call, () -> authorize(call, false));
    }

    @PluginMethod
    public void recover(PluginCall call) {
        invoke(call, () -> authorize(call, true));
    }

    @PluginMethod
    public void generate(PluginCall call) {
        invoke(call, () -> controller.submit(call));
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        invoke(
                call,
                () -> {
                    controller.cancel(
                            call.getString("requestId", ""), call.getString("session", ""));
                    call.resolve();
                });
    }

    @PluginMethod
    public void release(PluginCall call) {
        invoke(
                call,
                () -> {
                    controller.stop("CANCELLED");
                    call.resolve(controller.status());
                });
    }

    private void authorize(PluginCall call, boolean recover) {
        if (!controller.begin(recover)) {
            ColabController.reject(call, "BUSY");
            return;
        }
        call.resolve(controller.status());
        try {
            if (GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(getActivity())
                    != 0) {
                controller.abandon("PLAY_SERVICES");
                return;
            }
            String email =
                    controller.selectAccount(
                            Boolean.TRUE.equals(call.getBoolean("switchAccount", false)));
            AuthorizationRequest request = ColabIdentity.request(email);
            Identity.getAuthorizationClient(getActivity())
                    .authorize(request)
                    .addOnSuccessListener(
                            grant -> {
                                if (destroyed || !controller.awaitingAuth()) return;
                                if (!grant.hasResolution()) {
                                    accept(grant);
                                    return;
                                }
                                PendingIntent prompt = grant.getPendingIntent();
                                if (prompt == null) {
                                    controller.abandon("NO_PROMPT");
                                    return;
                                }
                                try {
                                    launcher.launch(
                                            new IntentSenderRequest.Builder(prompt).build());
                                } catch (Exception e) {
                                    controller.abandon("PROMPT_ERROR");
                                }
                            })
                    .addOnFailureListener(this::authError);
        } catch (Exception e) {
            authError(e);
        }
    }

    private void authError(Exception e) {
        if (destroyed || !controller.awaitingAuth()) return;
        int code = e instanceof ApiException ? ((ApiException) e).getStatusCode() : -1;
        controller.abandon(code == 16 || code == 12501 ? "CANCELLED" : "GOOGLE_" + code);
    }

    private void accept(AuthorizationResult grant) {
        try {
            controller.authorized(ColabIdentity.token(grant), this::confirm);
        } catch (Stop failure) {
            controller.abandon(failure.code);
        }
    }

    // No bridge method accepts GPU identifiers or can confirm an allocation on the user's behalf.
    private void confirm(ColabSession.Ready account) {
        if (!localPage()) {
            controller.abandon("CANCELLED");
            return;
        }
        String[] choices = new String[account.gpus.size() + 1];
        StringBuilder order = new StringBuilder();
        for (int i = 0; i < account.gpus.size(); i++) {
            if (i > 0) order.append(" → ");
            choices[i + 1] = account.gpus.get(i).label();
            order.append(choices[i + 1]);
        }
        choices[0] = "自动 · " + order;
        String title =
                String.format(
                        Locale.CHINA,
                        "选择 Colab GPU\n%s · 余额 %.3f 单元",
                        account.email,
                        account.balance);
        try {
            dialog =
                    new AlertDialog.Builder(getActivity())
                            .setTitle(title)
                            .setSingleChoiceItems(choices, 0, null)
                            .setPositiveButton(
                                    "下一步",
                                    (pick, which) -> {
                                        int selected =
                                                ((AlertDialog) pick)
                                                        .getListView()
                                                        .getCheckedItemPosition();
                                        confirmCost(account, choices[selected], selected);
                                    })
                            .setNegativeButton("取消", (d, w) -> controller.abandon("CANCELLED"))
                            .setOnCancelListener(d -> controller.abandon("CANCELLED"))
                            .create();
            showProtected();
        } catch (Exception e) {
            controller.abandon("PROMPT_ERROR");
        }
    }

    private void confirmCost(ColabSession.Ready account, String label, int selected) {
        if (!controller.awaitingChoice()) return;
        try {
            dialog =
                    new AlertDialog.Builder(getActivity())
                            .setTitle("确认启动 Colab")
                            .setMessage(
                                    String.format(
                                                    Locale.CHINA,
                                                    "%s · 余额 %.3f 单元\n%s",
                                                    account.email,
                                                    account.balance,
                                                    label)
                                            + "\n\n将使用此账号的计算单元。不同显卡费率不同，空闲也会计费。"
                                            + (selected == 0 ? "自动模式会依次尝试，可能使用高费率机型。" : "仅申请所选机型。")
                                            + "\n\n"
                                            + "由 Colab 下载约 6.94 GB 的 Animagine XL 4.0。空闲 10"
                                            + " 分钟或本次会话达到 40 分钟时自动释放。")
                            .setPositiveButton(
                                    "确认启动",
                                    (d, w) -> {
                                        if (localPage()) controller.launch(selected);
                                        else controller.abandon("CANCELLED");
                                    })
                            .setNegativeButton("取消", (d, w) -> controller.abandon("CANCELLED"))
                            .setOnCancelListener(d -> controller.abandon("CANCELLED"))
                            .create();
            showProtected();
        } catch (Exception e) {
            controller.abandon("PROMPT_ERROR");
        }
    }

    private void showProtected() {
        AlertDialog current = dialog;
        current.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        current.setOnDismissListener(
                d -> {
                    if (dialog == current) dialog = null;
                });
        current.show();
        current.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
    }

    @Override
    protected void handleOnDestroy() {
        destroyed = true;
        if (dialog != null) dialog.dismiss();
        if (controller != null) controller.detach(observer);
    }
}
