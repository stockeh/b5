"""Build and run the vendored PufferLib trainer and checkpoint inference.

    uv run rl.py train flagstaff [--train.total_timesteps=1e8 ...]
    uv run rl.py eval flagstaff [CKPT]       # batched CUDA evaluation
    uv run rl.py infer flagstaff [CKPT] [--episodes=N] [--greedy] [--trace=FILE]
    uv run rl.py sweep flagstaff [--sweep.max_runs=N ...]
    uv run rl.py best flagstaff              # top sweep trials
    uv run --group plot rl.py plot flagstaff [LOG.jsonl] [--out=FILE.png]
    uv run rl.py test flagstaff              # env and physics checks
    uv run rl.py build flagstaff [--cpu]

Any --section.key=value flag overrides a setting. --env.* settings of
flagstaff are declared in ocean/flagstaff/flagstaff_spec.h.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import sysconfig
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BUILD = ROOT / "build"
CUDA_LIBS = ["cublas", "cusolver", "curand"]


def cuda_home():
    """Prefer $CUDA_HOME, then the toolkit uv installed, then nvcc on PATH."""
    if os.environ.get("CUDA_HOME"):
        return Path(os.environ["CUDA_HOME"])
    wheel = Path(sysconfig.get_paths()["purelib"]) / "nvidia" / "cu13"
    if (wheel / "bin" / "nvcc").exists():
        return wheel
    nvcc = shutil.which("nvcc")
    if nvcc:
        return Path(nvcc).resolve().parent.parent
    sys.exit("No CUDA toolkit found. Training needs Linux with an NVIDIA GPU; "
             "`infer` runs on the CPU anywhere.")


def stale(binary, env):
    if not binary.exists():
        return True
    base = env.split("_")[0]  # flagstaff_race builds on flagstaff
    sources = [*(ROOT / "src").iterdir(), *(ROOT / "ocean" / env).rglob("*"),
               *(ROOT / "ocean" / base).glob("*.h"), *(ROOT / "env" / base).glob("*.h"), ROOT / "rl.py"]
    return max(p.stat().st_mtime for p in sources if p.is_file()) > binary.stat().st_mtime


def compile_(cmd, binary):
    BUILD.mkdir(exist_ok=True)
    print(f"Building {binary.relative_to(ROOT)} ...", file=sys.stderr)
    if subprocess.run([*cmd, "-o", str(binary)], cwd=ROOT).returncode:
        sys.exit("Build failed")
    return binary


def defines(header, env):
    flags = ["-I.", "-Isrc", f"-I{header.parent}", f'-DENV_HEADER="{header}"',
             f'-DPUFFER_ENV_NAME="{env}"']
    if "puf_env_defaults" in (ROOT / header).read_text():
        flags.append("-DPUF_ENV_DEFAULTS")
    return flags


def build_trainer(env, gpu_env=False, fp32=False):
    c_env, cu_env = Path(f"ocean/{env}/{env}.h"), Path(f"ocean/{env}/{env}.cu")
    header = cu_env if gpu_env or not (ROOT / c_env).exists() else c_env
    binary = BUILD / (env + ("-cu" if header == cu_env else "") + ("-f32" if fp32 else ""))
    if not stale(binary, env):
        return binary
    home = cuda_home()
    lib = home / "lib64" if (home / "lib64").exists() else home / "lib"
    # Wheels ship only versioned sonames, so link by exact file name.
    links = [f"-l:{next(lib.glob(f'lib{name}.so*')).name}" for name in CUDA_LIBS]
    cmd = [str(home / "bin" / "nvcc"), "-O2", "--threads", "0",
           f"-arch={os.environ.get('NVCC_ARCH', 'native')}", "-std=c++17",
           *defines(header, env), f"-I{home}/include", f"-I{home}/include/cccl",
           "-DPUFFERLIB_BUILD_MAIN", "-Xcompiler=-fopenmp",
           "-Xcompiler=-Wno-narrowing", "-Xcompiler=-Wno-unreachable-code",
           "--diag-suppress=2361,111,128",
           *(["-DPRECISION_FLOAT"] if fp32 else []),
           *os.environ.get("NVCC_EXTRA", "").split(),
           "src/pufferl.cu", f"-L{lib}", f"-Xlinker=-rpath={lib}", *links,
           "-lnvidia-ml", "-lm", "-Xlinker=-lpthread"]
    return compile_(cmd, binary)


def build_infer(env):
    header = Path(f"ocean/{env}/{env}.h")
    if not (ROOT / header).exists():
        sys.exit(f"CPU inference needs {header}")
    binary = BUILD / f"{env}-infer"
    if not stale(binary, env):
        return binary
    cmd = [os.environ.get("CC", "cc"), "-O2", *defines(header, env), "src/puffercpu.c", "-lm"]
    return compile_(cmd, binary)


def newest(pattern):
    files = sorted(ROOT.glob(pattern), key=lambda p: (p.stat().st_mtime, p.name))
    if not files:
        sys.exit(f"Nothing matches {pattern}. Train first.")
    return files[-1]


def checkpoint(env, arg):
    return Path(arg).resolve() if arg else newest(f"checkpoints/{env}/*/*.bin")


def read_ini(path):
    out, section = {}, ""
    for line in Path(path).read_text().splitlines():
        if line.startswith("["):
            section = line.strip("[]")
        elif "=" in line and not line.startswith("#"):
            key, value = (s.strip() for s in line.split("=", 1))
            out.setdefault(section, {})[key] = value
    return out


def run_config(ckpt):
    """Policy and env settings the checkpoint was trained with, from its run log."""
    log = ROOT / "logs" / ckpt.parent.parent.name / f"{ckpt.parent.name}.ini"
    if not log.exists():
        return []
    ini = read_ini(log)
    return [f"--{sec}.{k}={v}" for sec in ("policy", "env") for k, v in ini.get(sec, {}).items()]


def best(env, top=5):
    """Print the highest-scoring sweep trials and the settings they used."""
    trials = []
    for log in (ROOT / "logs" / env).glob("sweep_*.ini"):
        ini = read_ini(log)
        metric = ini["sweep"]["metric"]
        metric = metric if "/" in metric else f"env/{metric}"
        if metric in ini.get("metrics", {}):
            trials.append((float(ini["metrics"][metric].split(",")[-1]), log.stem, ini))
    if not trials:
        sys.exit("No finished sweep trials found.")
    sign = -1 if trials[0][2]["sweep"]["goal"] == "minimize" else 1
    for score, name, ini in sorted(trials, key=lambda t: -sign * t[0])[:top]:
        cost = float(ini["metrics"]["uptime"].split(",")[-1])
        print(f"{name}  score={score:.4g}  cost={cost:.0f}s")
        keys = [sec[6:].rsplit(".", 1) for sec in ini
                if sec.startswith("sweep.") and ini[sec]["distribution"] != "off"]
        print("  " + " ".join(f"--{a}.{b}={float(ini[a][b]):.6g}" for a, b in keys))


def test(env):
    cc = [os.environ.get("CC", "cc"), "-O2", "-Isrc"]
    checks = []
    if (ROOT / f"ocean/{env}/test_env.c").exists():
        checks.append((f"ocean/{env}/test_env.c", ROOT, ["-DPUF_ENV_DEFAULTS"], []))
    phys = ROOT / "env" / env
    if (phys / "tools/validate.c").exists():
        checks.append((f"env/{env}/tools/validate.c", phys, [], ["course.bin", "tools/traces.bin"]))
    if not checks:
        sys.exit(f"No tests for {env}")
    for src, cwd, flags, args in checks:
        binary = compile_([*cc, *flags, src, "-lm"], BUILD / f"{env}-{Path(src).stem}")
        if subprocess.run([str(binary), *args], cwd=cwd).returncode:
            sys.exit(f"{src} failed")


def read_log(path):
    return [json.loads(line) for line in Path(path).read_text().splitlines() if line]


def summarize(path):
    rows = read_log(path)
    if not rows:
        return
    last = rows[-1]
    # Skip the first interval, which includes CUDA graph capture.
    # and the last, which can be a sliver.
    first, end = (rows[1], rows[-2]) if len(rows) > 4 else (rows[0], last)
    steady = ((end["agent_steps"] - first["agent_steps"]) / (end["uptime"] - first["uptime"])
              if end is not first else last["SPS"])
    print(f"steps={last['agent_steps']:.0f} time={last['uptime']:.1f}s "
          f"sps={last['agent_steps'] / last['uptime']:.0f} steady_sps={steady:.0f}")
    final = [r for r in rows if r.get("env/n")]
    if final:
        print("last train log: " + " ".join(
            f"{k[4:]}={v:.4g}" for k, v in final[-1].items() if k.startswith("env/")))
    ini = path.with_suffix(".ini")
    if ini.exists():
        metrics = ini.read_text().partition("[metrics]")[2]
        for line in metrics.splitlines():
            if line.startswith("env/score ="):
                print(f"final score={float(line.rsplit(',', 1)[-1].split('=')[-1]):.4g}")
    print(f"log={path}")


def plot(path, out):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    rows = read_log(path)
    done = [r for r in rows if r.get("env/n")]
    have = done[0] if done else {}
    if "env/completed" in have:
        panels = [("episode_return", ["env/episode_return"]),
                  ("score (m/s)", ["env/score"]),
                  ("Episode outcome (share)", ["env/completed", "env/crash_rate",
                                               "env/offroad_rate", "env/stall_rate"]),
                  ("Distance per episode (m)", ["env/distance_m"]),
                  ("Shifts per minute", ["env/shifts_per_min"])]
    else:
        keys = [k for k in ("env/episode_return", "env/score", "env/perf", "env/episode_length")
                if k in have]
        if "env/score" in keys and all(r.get("env/score") == r.get("env/episode_return") for r in done):
            keys.remove("env/score")
        panels = [(k.removeprefix("env/"), [k]) for k in keys]
    panels.append(("Throughput (steps/s)", ["SPS"]))

    # Merge log rows into at most 100 bins, weighted by finished episodes.
    size = max(1, len(done) // 100)
    bins = [done[i:i + size] for i in range(0, len(done), size)]
    cols = 3 if len(panels) > 4 else len(panels)
    nrows = -(-len(panels) // cols)
    fig, axes = plt.subplots(nrows, cols, figsize=(4.6 * cols, 3.5 * nrows), squeeze=False)
    for ax, (title, keys) in zip(axes.flat, panels):
        for key in keys:
            if key == "SPS":
                pts = rows[1:-1] or rows
                ax.plot([r["agent_steps"] / 1e6 for r in pts], [r["SPS"] for r in pts])
                ax.set_ylim(bottom=0)
                continue
            x = [b[-1]["agent_steps"] / 1e6 for b in bins]
            y = [sum(r[key] * r["env/n"] for r in b) / sum(r["env/n"] for r in b) for b in bins]
            ax.plot(x, y, label=key.removeprefix("env/"))
        if len(keys) > 1:
            ax.legend(fontsize=8)
        ax.set(title=title, xlabel="million steps")
        ax.grid(alpha=0.3)
    for ax in list(axes.flat)[len(panels):]:
        ax.axis("off")
    fig.suptitle(f"{path.parent.name} / {path.stem} ({rows[-1]['uptime']:.0f}s)")
    fig.tight_layout()
    fig.savefig(out, dpi=120)
    print(out)


def main():
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("cmd", choices=["build", "train", "eval", "infer", "sweep", "best", "plot", "test"])
    p.add_argument("env")
    p.add_argument("path", nargs="?", help="checkpoint (eval, infer) or log (plot); default newest")
    p.add_argument("--cu", action="store_true", help="use the CUDA env source <env>.cu")
    p.add_argument("--float", action="store_true", help="train in float32")
    p.add_argument("--cpu", action="store_true", help="build: compile CPU inference only")
    p.add_argument("--out", help="plot: output image")
    args, rest = p.parse_known_args()
    env = args.env
    if not (ROOT / "ocean" / env).is_dir():
        sys.exit(f"Unknown env '{env}'. Available: "
                 + ", ".join(sorted(d.name for d in (ROOT / "ocean").iterdir())))

    if args.cmd == "test":
        return test(env)
    if args.cmd == "best":
        return best(env)
    if args.cmd == "plot":
        log = Path(args.path).resolve() if args.path else newest(f"logs/{env}/*.jsonl")
        return plot(log, args.out or log.with_suffix(".png"))

    if args.cmd == "infer" or (args.cmd == "build" and args.cpu):
        binary = build_infer(env)
        if args.cmd == "build":
            return print(binary)
        ckpt = checkpoint(env, args.path)
        rest = [f"--trace={Path(a[8:]).resolve()}" if a.startswith("--trace=") else a for a in rest]
        cmd = [binary, ckpt, *run_config(ckpt), *rest]
    else:
        binary = build_trainer(env, args.cu, args.float)
        if args.cmd == "build":
            return print(binary)
        cmd = [binary, args.cmd]
        if args.cmd == "eval":
            ckpt = checkpoint(env, args.path)
            cmd += [ckpt, *run_config(ckpt)]
        elif args.cmd == "train" and not any("run_id=" in a or "run-id=" in a for a in rest):
            cmd.append(f"--base.run_id={time.strftime('%Y%m%d-%H%M%S')}")
        cmd += rest

    code = subprocess.run([str(c) for c in cmd], cwd=ROOT).returncode
    if code:
        sys.exit(code)
    if args.cmd == "train":
        run_id = next(str(c).split("=", 1)[1] for c in reversed(cmd)
                      if "run_id=" in str(c) or "run-id=" in str(c))
        summarize(ROOT / "logs" / env / f"{run_id}.jsonl")
        ckpts = sorted((ROOT / "checkpoints" / env / run_id).glob("*.bin"))
        if ckpts:
            print(f"checkpoint={ckpts[-1]}")


if __name__ == "__main__":
    main()
