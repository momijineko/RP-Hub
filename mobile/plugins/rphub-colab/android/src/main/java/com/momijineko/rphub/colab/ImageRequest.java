package com.momijineko.rphub.colab;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** Only bounded image data crosses into the fixed Colab program. No executable user input. */
final class ImageRequest {
    final String id = UUID.randomUUID().toString().replace("-", "");
    final int width, height;
    private final String prompt, negative;
    private final long seed;

    ImageRequest(String prompt, String negative, String size, long seed) throws Stop {
        if (prompt == null
                || prompt.trim().isEmpty()
                || prompt.length() > 4096
                || negative == null
                || negative.length() > 2048
                || seed < 0
                || seed > 4294967295L) throw new Stop("BAD_INPUT");
        this.prompt = prompt;
        this.negative = negative;
        this.seed = seed;
        switch (size) {
            case "768x768":
                width = height = 768;
                break;
            case "640x960":
                width = 640;
                height = 960;
                break;
            case "960x640":
                width = 960;
                height = 640;
                break;
            default:
                throw new Stop("BAD_SIZE");
        }
    }

    String command() throws Exception {
        JSONObject args =
                new JSONObject()
                        .put("id", id)
                        .put("prompt", prompt)
                        .put("negative", negative)
                        .put("width", width)
                        .put("height", height)
                        .put("seed", seed);
        return "rph_run('draw', '"
                + ColabHttp.hex(args.toString().getBytes(StandardCharsets.UTF_8))
                + "')";
    }
}
