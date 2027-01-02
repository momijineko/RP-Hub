"""Fixed stages for a user-confirmed RP-Hub Colab runtime. No Google credentials here."""

import concurrent.futures as futures
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time

# The APK sets RPH_JOB and RPH_MODEL using its random runtime name and a local manifest.
assert re.fullmatch(r"rphub-img-[0-9a-f]{32}", RPH_JOB)
assert RPH_MODEL["repository"] == "cagliostrolab/animagine-xl-4.0"
assert RPH_MODEL["revision"] == "2b7c1b397761bf5bd3cc42e5b39ec99314a75a96"
_RPH_ROOT = Path("/content") / RPH_JOB
_RPH_MODEL_DIR = _RPH_ROOT / "model"
_RPH_SIZE = 6941188051
_RPH_PART = 256 * 1024 * 1024
_RPH_FILES = RPH_MODEL["files"]
assert len(_RPH_FILES) == 18 and sum(f["bytes"] for f in _RPH_FILES) == _RPH_SIZE
assert len({f["path"] for f in _RPH_FILES}) == len(_RPH_FILES)
assert all(
    re.fullmatch(r"[a-zA-Z0-9_./-]+", f["path"])
    and ".." not in f["path"]
    and not f["path"].startswith("/")
    and re.fullmatch("[a-f0-9]{64}", f["sha256"])
    for f in _RPH_FILES
)
if globals().get("_rph_current") != RPH_JOB:
    _rph_current = RPH_JOB
    _rph_done = {}
    _rph_timer = None
    _rph_end = time.monotonic() + 41 * 60


def _rph_release_later():
    # Best effort if the handset loses connectivity. The APK independently deletes and checks.
    for _ in range(3):
        try:
            from google.colab import runtime

            runtime.unassign()
            return
        except Exception:
            time.sleep(12)


def _rph_arm(seconds):
    global _rph_timer
    remaining = _rph_end - time.monotonic()
    if remaining <= 0:
        raise TimeoutError()
    if _rph_timer is not None:
        _rph_timer.cancel()
    _rph_timer = threading.Timer(min(seconds, remaining), _rph_release_later)
    _rph_timer.daemon = True
    _rph_timer.start()


def _rph_boot():
    if _rph_timer is None:
        _rph_arm(540)
    info = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader,nounits"],
        text=True,
        timeout=12,
    )
    assert len(info.strip().splitlines()) == 1
    name, memory = info.strip().split(",")
    # The REST runtimeSpec is checked against the selected model and shape on Android.
    # Colab SKU names can differ from nvidia-smi (e.g. G4).
    assert name.strip() and int(memory) >= 14000
    if RPH_GPU in ("T4", "L4", "A100", "H100"):
        assert re.search(r"\b" + RPH_GPU + r"\b", name, re.IGNORECASE)
    _RPH_MODEL_DIR.mkdir(parents=True, exist_ok=True)
    (_RPH_ROOT / "ready.txt").write_bytes(RPH_JOB.encode("ascii"))
    if shutil.disk_usage(_RPH_ROOT).free < _RPH_SIZE + 1024**3:
        raise OSError("space")
    # This is the environment used in the earlier T4 test. Do not replace working packages.
    required = {
        "diffusers": "0.43.0",
        "transformers": "5.24.1",
        "accelerate": "1.16.0",
        "safetensors": "0.8.0",
        "peft": "0.22.0",
    }
    missing = [n + "==" + v for n, v in required.items() if importlib.util.find_spec(n) is None]
    if missing:
        subprocess.run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "--quiet",
                "--disable-pip-version-check",
                "--only-binary=:all:",
                *missing,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=True,
            timeout=90,
        )
        importlib.invalidate_caches()
    return {"gpu": RPH_GPU, "guard": _rph_timer.is_alive(), "added": len(missing)}


def _rph_part(item, start, end):
    import requests

    local = _RPH_MODEL_DIR / item["path"]
    url = "https://huggingface.co/{repository}/resolve/{revision}/".format(**RPH_MODEL) + item["path"]
    partial = start != 0 or end + 1 != item["bytes"]
    for attempt in range(3):
        try:
            headers = {"Accept-Encoding": "identity"}
            if partial:
                headers["Range"] = "bytes=%d-%d" % (start, end)
            with requests.get(
                url,
                params={"download": "true", "part": str(start), "r": str(attempt)},
                headers=headers,
                stream=True,
                timeout=(12, 33),
            ) as reply:
                reply.raise_for_status()
                if partial:
                    expected = "bytes %d-%d/%d" % (start, end, item["bytes"])
                    if reply.status_code != 206 or reply.headers.get("Content-Range") != expected:
                        raise IOError("range")
                elif reply.status_code != 200:
                    raise IOError("response")
                pos = start
                with local.open("r+b") as file:
                    file.seek(start)
                    for chunk in reply.iter_content(1024 * 1024):
                        if pos + len(chunk) > end + 1:
                            raise IOError("oversize")
                        pos += file.write(chunk)
                if pos != end + 1:
                    raise IOError("short")
            return pos - start
        except (OSError, requests.RequestException):
            if attempt == 2:
                raise
            time.sleep(1 + 2 * attempt)


def _rph_download():
    work = []
    for entry in _RPH_FILES:
        local = _RPH_MODEL_DIR / entry["path"]
        local.parent.mkdir(parents=True, exist_ok=True)
        with local.open("wb") as f:
            f.truncate(entry["bytes"])
        for pos in range(0, entry["bytes"], _RPH_PART):
            work.append((entry, pos, min(pos + _RPH_PART, entry["bytes"]) - 1))
    work.sort(key=lambda job: job[2] - job[1], reverse=True)
    with futures.ThreadPoolExecutor(6) as pool:
        total = sum(pool.map(lambda job: _rph_part(*job), work))
    assert total == _RPH_SIZE
    return {"bytes": total}


def _rph_verify():
    def verify(item):
        path = _RPH_MODEL_DIR / item["path"]
        if path.stat().st_size != item["bytes"]:
            raise ValueError("size")
        d = hashlib.sha256()
        with path.open("rb") as f:
            for block in iter(lambda: f.read(4 * 1024 * 1024), b""):
                d.update(block)
        if d.hexdigest() != item["sha256"]:
            raise ValueError("hash")
        return 1

    with futures.ThreadPoolExecutor(2) as pool:
        count = sum(pool.map(verify, _RPH_FILES))
    return {"files": count}


def _rph_load():
    global _rph_pipe
    import torch
    from diffusers import StableDiffusionXLPipeline, EulerAncestralDiscreteScheduler

    assert torch.cuda.is_available()
    pipe = StableDiffusionXLPipeline.from_pretrained(
        str(_RPH_MODEL_DIR),
        local_files_only=True,
        torch_dtype=torch.float16,
        use_safetensors=True,
        add_watermarker=False,
    )
    pipe.scheduler = EulerAncestralDiscreteScheduler.from_config(pipe.scheduler.config)
    pipe.set_progress_bar_config(disable=True)
    _rph_pipe = pipe.to("cuda")
    _rph_arm(660)
    return {"cuda": True}


def _rph_draw(args):
    import torch
    from PIL import ImageStat

    prompt, negative = args["prompt"], args["negative"]
    w, h, seed = args["width"], args["height"], args["seed"]
    assert isinstance(prompt, str) and prompt.strip() and len(prompt) <= 4096
    assert isinstance(negative, str) and len(negative) <= 2048
    assert (w, h) in ((768, 768), (640, 960), (960, 640))
    assert type(seed) is int and 0 <= seed <= 4294967295
    _rph_arm(240)
    with torch.inference_mode():
        image = _rph_pipe(
            prompt,
            negative_prompt=negative,
            width=w,
            height=h,
            num_inference_steps=16,
            guidance_scale=5.5,
            generator=torch.Generator(device="cuda").manual_seed(seed),
        ).images[0]
    assert image.size == (w, h) and max(ImageStat.Stat(image).stddev) > 2
    fp = _RPH_ROOT / (args["id"] + ".png")
    image.save(fp, format="PNG")
    data = fp.read_bytes()
    _rph_arm(660)
    return {
        "id": args["id"],
        "width": w,
        "height": h,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


def rph_run(stage, encoded=None):
    # Reattachment after a transport timeout must not repeat a completed draw.
    steps = {"boot": _rph_boot, "download": _rph_download, "verify": _rph_verify, "load": _rph_load}
    if stage == "draw":
        assert _rph_done["load"]["ok"]
        args = json.loads(bytes.fromhex(encoded).decode("utf-8"))
        key = args["id"]
        assert re.fullmatch("[0-9a-f]{32}", key)
    else:
        assert stage in steps
        key = stage
        for name in steps:
            if name == stage:
                break
            assert _rph_done.get(name, {}).get("ok")
    if key not in _rph_done:
        started = time.monotonic()
        try:
            summary = _rph_draw(args) if stage == "draw" else steps[stage]()
            summary.update(ok=True)
        except Exception as error:
            summary = {"ok": False, "kind": type(error).__name__[:42]}
            if getattr(error, "response", None) is not None:
                summary["http"] = error.response.status_code
        summary.update(stage=stage, elapsed=round(time.monotonic() - started, 2))
        _rph_done[key] = summary
    print("RPH_RESULT=" + json.dumps(_rph_done[key], separators=(",", ":")))
