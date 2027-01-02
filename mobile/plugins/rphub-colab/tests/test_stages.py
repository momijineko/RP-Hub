"""CPU-only protocol checks. No external downloads, GPU, pip, or runtime calls."""

import contextlib
import hashlib
import io
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

assets = Path(__file__).resolve().parent.parent / "android/src/main/assets/rphub_colab"
job = "rphub-img-" + "a" * 32
program = (
    "RPH_GPU = 'T4'\nRPH_JOB = '"
    + job
    + "'\nRPH_MODEL = "
    + (assets / "model.json").read_text().strip()
    + "\n"
    + (assets / "generate.py").read_text()
    + "\n"
)


class Response:
    def __init__(self, data, start, end, partial, wrong=False):
        self.data = data[start : end + 1]
        self.status_code = 206 if partial else 200
        self.headers = {"Content-Range": "bytes %d-%d/%d" % (start, end, len(data) + (1 if wrong else 0))}

    def raise_for_status(self):
        pass

    def iter_content(self, chunk_size):
        for pos in range(0, len(self.data), 5):
            yield self.data[pos : pos + 5]

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass


class Stages(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.env = {}
        exec(compile(program, "boot", "exec"), self.env)
        self.env["_RPH_ROOT"] = self.root
        self.env["_RPH_MODEL_DIR"] = self.root / "model"
        self.env["time"] = SimpleNamespace(monotonic=__import__("time").monotonic, sleep=lambda n: None)
        self.samples = {"one.bin": b"private sample", "nested/two.bin": bytes(range(93))}
        self.files = [
            {"path": k, "bytes": len(v), "sha256": hashlib.sha256(v).hexdigest()}
            for k, v in self.samples.items()
        ]
        self.env.update(_RPH_FILES=self.files, _RPH_PART=17, _RPH_SIZE=sum(map(len, self.samples.values())))
        self.seen = []
        # Exercise HTTP range handling without requiring requests or network access in CI.
        fake_requests = SimpleNamespace(get=None, RequestException=RuntimeError)
        modules = patch.dict(sys.modules, {"requests": fake_requests})
        modules.start()
        self.addCleanup(modules.stop)

    def response(self, url, *, params, headers, stream, timeout, wrong=False):
        path = url.split(self.env["RPH_MODEL"]["revision"] + "/")[-1]
        self.assertTrue(url.startswith("https://huggingface.co/cagliostrolab/animagine-xl-4.0/resolve/"))
        self.assertEqual(headers["Accept-Encoding"], "identity")
        self.assertNotIn("Authorization", headers)
        self.assertTrue(stream)
        data = self.samples[path]
        partial = "Range" in headers
        start, end = map(int, headers["Range"][6:].split("-")) if partial else (0, len(data) - 1)
        self.assertEqual(str(start), params["part"])
        self.seen.append((path, start, end))
        return Response(data, start, end, partial, wrong)

    def invoke(self, stage):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            exec("rph_run('" + stage + "')", self.env)
        line = out.getvalue().strip()
        self.assertTrue(line.startswith("RPH_RESULT="))
        return json.loads(line.split("=", 1)[1])

    def test_real_manifest(self):
        m = self.env["RPH_MODEL"]
        self.assertEqual(len(m["files"]), 18)
        self.assertEqual(sum(f["bytes"] for f in m["files"]), 6941188051)
        self.assertEqual(len({f["path"] for f in m["files"]}), 18)
        self.assertEqual(sum(f["path"].endswith(".safetensors") for f in m["files"]), 4)

    def test_boot_only_starts_one_guard(self):
        class Timer:
            def __init__(self, seconds, callback):
                self.seconds = seconds
                self.callback = callback
                self.alive = False

            def start(self):
                self.alive = True

            def is_alive(self):
                return self.alive

        self.env["threading"] = SimpleNamespace(Timer=Timer)
        self.env["subprocess"] = SimpleNamespace(check_output=lambda *a, **k: "Tesla T4, 15360\n")
        with patch("importlib.util.find_spec", return_value=object()):
            r = self.invoke("boot")
            self.assertTrue(r["guard"] and r["ok"])
            guard = self.env["_rph_timer"]
            self.assertEqual(guard.seconds, 540)
            self.assertEqual((self.root / "ready.txt").read_text(), job)
            self.assertEqual(r, self.invoke("boot"))
            self.assertIs(self.env["_rph_timer"], guard)

    def test_reject_other_gpu(self):
        self.env["_rph_timer"] = object()
        self.env["subprocess"] = SimpleNamespace(check_output=lambda *a, **k: "NVIDIA L4, 23034\n")
        result = self.invoke("boot")
        self.assertFalse(result["ok"])
        self.assertEqual(result["kind"], "AssertionError")

    def test_order_enforced(self):
        with self.assertRaises(AssertionError):
            self.invoke("load")

    def test_parallel_download_verify_and_idempotence(self):
        self.env["_rph_done"] = {"boot": {"ok": True}}
        with patch("requests.get", side_effect=self.response):
            result = self.invoke("download")
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["bytes"], 107)
            self.assertEqual(len(self.seen), 7)
            self.assertEqual(result, self.invoke("download"))
            self.assertEqual(len(self.seen), 7)
            self.assertTrue(self.invoke("verify")["ok"])
            for name, value in self.samples.items():
                self.assertEqual((self.root / "model" / name).read_bytes(), value)
            (self.root / "model" / "one.bin").write_bytes(b"X" * 14)
            with self.assertRaises(ValueError):
                self.env["_rph_verify"]()

    def test_bad_range_retries_exactly_three_times(self):
        item = self.files[1]
        output = self.root / "model" / item["path"]
        output.parent.mkdir(parents=True)
        output.touch()
        with patch("requests.get", side_effect=lambda *a, **k: self.response(*a, **k, wrong=True)):
            with self.assertRaises(OSError):
                self.env["_rph_part"](item, 0, 16)
        self.assertEqual(len(self.seen), 3)
        self.assertEqual(output.stat().st_size, 0)

    def test_no_exception_detail_leak(self):
        def fail():
            raise RuntimeError("not-for-report")

        self.env["_rph_boot"] = fail
        output = self.invoke("boot")
        self.assertFalse(output["ok"])
        self.assertEqual(output["kind"], "RuntimeError")
        self.assertNotIn("not-for-report", str(output))

    def test_available_gpu_models(self):
        for sku, hardware in [
            ("L4", "NVIDIA L4"),
            ("A100", "NVIDIA A100-SXM4-40GB"),
            ("G4", "NVIDIA RTX PRO 6000 Blackwell Server Edition"),
        ]:
            self.env["RPH_GPU"] = sku
            self.env["_rph_timer"] = SimpleNamespace(is_alive=lambda: True)
            self.env["subprocess"] = SimpleNamespace(check_output=lambda *a, **k: hardware + ", 24000")
            with patch("importlib.util.find_spec", return_value=object()):
                self.assertEqual(self.env["_rph_boot"]()["gpu"], sku)

    def test_draw_parameters_multiple_images_and_reattachment(self):
        calls = []
        self.env["_rph_done"] = {"load": {"ok": True}}

        def draw(args):
            calls.append(args)
            return {"id": args["id"], "width": args["width"], "height": args["height"]}

        self.env["_rph_draw"] = draw
        for image_id in ["b" * 32, "b" * 32, "c" * 32]:
            args = dict(
                id=image_id,
                prompt="灯塔' )\\n # comment",
                negative="negative",
                width=640,
                height=960,
                seed=4294967295,
            )
            encoded = json.dumps(args, ensure_ascii=False).encode().hex()
            with contextlib.redirect_stdout(io.StringIO()) as out:
                self.env["rph_run"]("draw", encoded)
            self.assertEqual(json.loads(out.getvalue().split("=", 1)[1])["id"], image_id)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[-1], args)
        args["id"] = "../unsafe"
        with self.assertRaises(AssertionError):
            self.env["rph_run"]("draw", json.dumps(args).encode().hex())

    def test_pipeline_inputs_and_output_metadata(self):
        # Stub only the heavyweight libraries. Run the APK's actual draw and hashing code.
        calls, guards = [], []
        data = b"encoded fixture"

        def save(path, format):
            self.assertEqual(format, "PNG")
            path.write_bytes(data)

        def run(prompt, **options):
            calls.append((prompt, options))
            return SimpleNamespace(images=[SimpleNamespace(size=(960, 640), save=save)])

        generator = SimpleNamespace(manual_seed=lambda seed: seed)
        torch = SimpleNamespace(
            inference_mode=contextlib.nullcontext,
            Generator=lambda device: generator if device == "cuda" else None,
        )
        pil = SimpleNamespace(ImageStat=SimpleNamespace(Stat=lambda image: SimpleNamespace(stddev=[4])))
        self.env.update(_rph_pipe=run, _rph_arm=guards.append)
        args = dict(
            id="e" * 32, prompt="lighthouse", negative="low quality", width=960, height=640, seed=4294967295
        )
        with patch.dict(sys.modules, {"torch": torch, "PIL": pil}):
            result = self.env["_rph_draw"](args)
            for overrides in ({"width": 123}, {"prompt": ""}, {"seed": -1}, {"seed": True}):
                with self.assertRaises(AssertionError):
                    self.env["_rph_draw"]({**args, **overrides})
        self.assertEqual(guards, [240, 660])
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], args["prompt"])
        self.assertEqual(calls[0][1]["negative_prompt"], args["negative"])
        self.assertEqual(calls[0][1]["generator"], args["seed"])
        self.assertEqual(result["sha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(result["bytes"], len(data))
        self.assertEqual((self.root / (args["id"] + ".png")).read_bytes(), data)

    def test_runtime_guard_retries_only_unassign(self):
        attempts = []

        def unassign():
            attempts.append(1)
            if len(attempts) < 3:
                raise OSError("offline")

        colab = SimpleNamespace(runtime=SimpleNamespace(unassign=unassign))
        with patch.dict(sys.modules, {"google.colab": colab}):
            self.env["_rph_release_later"]()
        self.assertEqual(len(attempts), 3)

    def test_idle_guard_renewal_is_bounded(self):
        class Timer:
            def __init__(self, seconds, callback):
                self.seconds = seconds
                self.alive = False

            def start(self):
                self.alive = True

            def cancel(self):
                self.alive = False

        self.env["threading"] = SimpleNamespace(Timer=Timer)
        self.env["time"] = SimpleNamespace(monotonic=lambda: 100)
        self.env["_rph_end"] = 800
        self.env["_rph_arm"](660)
        guard = self.env["_rph_timer"]
        self.assertEqual(guard.seconds, 660)
        self.env["time"] = SimpleNamespace(monotonic=lambda: 720)
        self.env["_rph_arm"](660)
        self.assertFalse(guard.alive)
        self.assertEqual(self.env["_rph_timer"].seconds, 80)

    def test_reattachment_same_job(self):
        self.env["_rph_done"] = {"boot": {"ok": True, "stage": "boot"}}
        exec(program, self.env)
        self.assertEqual(self.invoke("boot"), {"ok": True, "stage": "boot"})


if __name__ == "__main__":
    unittest.main(verbosity=2)
