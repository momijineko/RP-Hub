package com.momijineko.rphub.colab;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.util.AtomicFile;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/** Device-local ownership journal, never included in Android or RP-Hub backups. */
final class ColabStore implements ColabSession.Journal {
    private final AtomicFile file;

    ColabStore(Context context) {
        file = new AtomicFile(new File(context.getNoBackupFilesDir(), "colab-runtime.json"));
    }

    boolean pending() {
        return file.getBaseFile().exists()
                || new File(file.getBaseFile().getPath() + ".bak").exists();
    }

    @Override
    public ColabSession.Ticket read() throws Exception {
        if (!pending()) return null;
        try (InputStream in = file.openRead()) {
            return ColabSession.Ticket.parse(
                    new String(ColabHttp.read(in, 8192), StandardCharsets.UTF_8));
        }
    }

    @Override
    public void write(ColabSession.Ticket ticket) throws Exception {
        byte[] data = ticket.json().toString().getBytes(StandardCharsets.UTF_8);
        FileOutputStream output = file.startWrite();
        try {
            output.write(data);
            file.finishWrite(output);
        } catch (Exception e) {
            file.failWrite(output);
            throw new Stop("JOURNAL");
        }
        // AtomicFile can log a failed rename instead of throwing.
        if (!Arrays.equals(data, file.readFully())) throw new Stop("JOURNAL");
    }

    @Override
    public void clear() throws Stop {
        file.delete();
        if (pending()) throw new Stop("JOURNAL");
    }

    static void validatePng(byte[] raw, ImageRequest request) throws Stop {
        if (raw.length < 24
                || raw.length > ColabHttp.MAX_IMAGE
                || !Arrays.equals(
                        Arrays.copyOf(raw, 8), new byte[] {(byte) 137, 80, 78, 71, 13, 10, 26, 10}))
            throw new Stop("PNG_HEADER");
        BitmapFactory.Options option = new BitmapFactory.Options();
        option.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(raw, 0, raw.length, option);
        if (option.outWidth != request.width
                || option.outHeight != request.height
                || !"image/png".equals(option.outMimeType)) throw new Stop("PNG_BOUNDS");
        Bitmap bitmap = BitmapFactory.decodeByteArray(raw, 0, raw.length);
        if (bitmap == null) throw new Stop("PNG_DECODE");
        try {
            if (bitmap.getWidth() != request.width || bitmap.getHeight() != request.height)
                throw new Stop("PNG_DECODE");
            int base = bitmap.getPixel(0, 0);
            for (int y = 0; y < request.height; y += 12)
                for (int x = 0; x < request.width; x += 12)
                    if (bitmap.getPixel(x, y) != base) return;
            throw new Stop("PNG_EMPTY");
        } finally {
            bitmap.recycle();
        }
    }
}
