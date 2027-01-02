package com.momijineko.rphub.colab;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;

/** Only a spec returned for this account may be chosen in the native confirmation dialog. */
final class Gpu {
    final String accelerator, shape;

    private Gpu(String accelerator, String shape) {
        this.accelerator = accelerator;
        this.shape = shape;
    }

    String label() {
        return accelerator + ("SHAPE_HIGHMEM".equals(shape) ? "（高内存）" : "");
    }

    JSONObject key() throws Exception {
        return new JSONObject()
                .put("variant", "VARIANT_GPU")
                .put("accelerator", accelerator)
                .put("shape", shape);
    }

    boolean matches(JSONObject spec) {
        return spec != null
                && "VARIANT_GPU".equals(spec.optString("variant"))
                && accelerator.equals(spec.optString("accelerator"))
                && shape.equals(spec.optString("shape"));
    }

    static Gpu parse(JSONObject key) throws Stop {
        if (key == null || !"VARIANT_GPU".equals(key.optString("variant")))
            throw new Stop("WRONG_SPEC");
        String name = key.optString("accelerator", "");
        String shape = key.optString("shape", "");
        if (!name.matches("[A-Za-z0-9][A-Za-z0-9._ -]{0,47}")
                || "NONE".equals(name)
                || !shape.matches("SHAPE_(STANDARD|HIGHMEM)")) throw new Stop("WRONG_SPEC");
        return new Gpu(name, shape);
    }

    static List<Gpu> eligible(JSONObject body) throws Exception {
        JSONArray specs = body.getJSONArray("runtimeSpecs");
        // Keep Google's order among other models. Prefer the standard shape for each model.
        LinkedHashMap<String, Gpu> models = new LinkedHashMap<>();
        for (int i = 0; i < specs.length(); i++) {
            JSONObject spec = specs.getJSONObject(i);
            if (!spec.optBoolean("eligible")) continue;
            Gpu gpu;
            try {
                gpu = parse(spec.optJSONObject("key"));
            } catch (Stop ignored) {
                continue;
            }
            if (!models.containsKey(gpu.accelerator) || gpu.shape.equals("SHAPE_STANDARD")) {
                models.put(gpu.accelerator, gpu);
            }
        }
        if (models.isEmpty()) throw new Stop("NO_GPU");
        List<Gpu> order = new ArrayList<>();
        if (models.containsKey("L4")) order.add(models.remove("L4"));
        if (models.containsKey("A100")) order.add(models.remove("A100"));
        Gpu fallback = models.remove("T4");
        order.addAll(models.values());
        if (fallback != null) order.add(fallback);
        return order;
    }
}
