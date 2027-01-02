package com.momijineko.rphub.colab;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** A device-local hint for Google Play services. Never persist access or refresh tokens. */
final class ColabAccountStore {
    private static final String ALIAS = "rphub.colab.account.v1";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final int IV_BYTES = 12;
    private final AtomicFile file;

    static final class Saved {
        final String email, owner;

        Saved(String email, String owner) throws Stop {
            if (email == null
                    || email.length() > 320
                    || !email.matches("[^\\s@]+@[^\\s@]+")
                    || !owner.matches("[0-9a-f]{64}")) throw new Stop("ACCOUNT_STORAGE");
            this.email = email;
            this.owner = owner;
        }
    }

    ColabAccountStore(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "colab-account-v1"));
    }

    boolean exists() {
        return file.getBaseFile().exists()
                || new File(file.getBaseFile().getPath() + ".bak").exists();
    }

    private KeyStore keys() throws Exception {
        KeyStore keys = KeyStore.getInstance(KEYSTORE);
        keys.load(null);
        return keys;
    }

    private SecretKey key(boolean create) throws Exception {
        SecretKey existing = (SecretKey) keys().getKey(ALIAS, null);
        if (existing != null) return existing;
        if (!create) throw new Stop("ACCOUNT_STORAGE");
        KeyGenerator generator =
                KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(
                new KeyGenParameterSpec.Builder(
                                ALIAS,
                                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .build());
        return generator.generateKey();
    }

    Saved read() throws Exception {
        byte[] bytes;
        try (InputStream in = file.openRead()) {
            bytes = ColabHttp.read(in, 4096);
        }
        if (bytes.length <= IV_BYTES + 16) throw new Stop("ACCOUNT_STORAGE");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, key(false), new GCMParameterSpec(128, bytes, 0, IV_BYTES));
        byte[] data = cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES);
        JSONObject obj = new JSONObject(new String(data, StandardCharsets.UTF_8));
        return new Saved(obj.getString("email"), obj.getString("owner"));
    }

    void write(Saved value) throws Exception {
        byte[] data =
                new JSONObject()
                        .put("email", value.email)
                        .put("owner", value.owner)
                        .toString()
                        .getBytes(StandardCharsets.UTF_8);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key(true));
        byte[] ciphertext = cipher.doFinal(data);
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new Stop("ACCOUNT_STORAGE");
        byte[] bytes =
                ByteBuffer.allocate(IV_BYTES + ciphertext.length).put(iv).put(ciphertext).array();
        FileOutputStream output = file.startWrite();
        try {
            output.write(bytes);
            file.finishWrite(output);
        } catch (Exception failure) {
            file.failWrite(output);
            throw failure;
        }
        if (!Arrays.equals(bytes, file.readFully())) throw new Stop("ACCOUNT_STORAGE");
    }

    void clear() throws Exception {
        file.delete();
        if (exists()) throw new Stop("ACCOUNT_STORAGE");
        keys().deleteEntry(ALIAS);
    }
}
