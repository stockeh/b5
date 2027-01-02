# b5 RL

Trains a policy to drive Flagstaff Road with keyboard inputs, then records one
drive that the game replays as a ghost car. This is a self-contained
[uv](https://docs.astral.sh/uv/) project around a trimmed
[PufferLib](https://github.com/PufferAI/PufferLib) 5.0 (commit
`64e45702080a4fd60873ba0fbd0de6f08a16520b`, MIT license in `LICENSE`).
The web app ignores this directory.

**State, actions, reward, termination and all environment settings are defined
in one place: [`ocean/flagstaff/flagstaff_spec.h`](ocean/flagstaff/flagstaff_spec.h).**

## Usage

Run from `rl/`. Training needs Linux, an NVIDIA GPU with driver 580 or newer,
and a C/C++ compiler. uv installs the CUDA 13 toolkit, so no system CUDA is needed.

```sh
uv run rl.py test flagstaff
uv run rl.py train flagstaff --base.run_id=main          # builds on first use
uv run --group plot rl.py plot flagstaff                 # logs/flagstaff/main.png
uv run rl.py eval flagstaff                              # batched CUDA eval
uv run rl.py infer flagstaff --env.eval_mode=1 --trace=../public/ghost.json
```

Then run `pnpm dev` at the repo root and open `http://localhost:3000/?ghost=1`.

Any `--section.key=value` overrides a setting from `config/default.ini`,
`config/<env>.ini` or `flagstaff_spec.h`:

```sh
uv run rl.py train flagstaff --train.total_timesteps=80000000 --train.learning_rate=0.02
uv run rl.py train flagstaff --env.seg_end_pct=100 --env.max_episode_s=90 \
    --env.perf_speed=30 --train.total_timesteps=500000000   # whole course
```

Checkpoints go to `checkpoints/<env>/<run>/` and logs to `logs/<env>/<run>.{ini,jsonl}`.
`eval` and `infer` take an optional checkpoint path (default: the newest) and
read the policy shape and env settings back from that run's log.

`infer` samples actions as in training. Options: `--episodes=N`, `--seed=N`,
`--greedy`, `--trace=FILE`. It runs on the CPU and needs only a C compiler.
On a Linux machine without a GPU, add `--no-group cuda` to `uv run`.

## Live ghost and racing

`live/` compiles the same environment, physics and inference to WebAssembly,
so the game can run a policy itself. `build.py` packs the module, the
checkpoint and the part of the course the segment needs into one file.

```sh
python3 live/build.py checkpoints/flagstaff_race/RUN   # newest checkpoint -> ?ghost=race
python3 live/build.py CKPT.bin                         # reads CKPT.ini or the run's saved .ini
python3 live/build.py SOLO.bin --env.seg_end_pct=25    # solo checkpoint -> ?ghost=live
```

Racing and solo checkpoints are told apart by size. Swapping a checkpoint
reuses the compiled module. Recompiling needs zig or uv. Add `&seed=N` to the
URL to repeat a drive.

```sh
cc -O2 -o build/race_check live/race_check.c -lm && build/race_check build/live-course.bin CKPT.bin
node live/parity.mjs SOLO.bin   # native vs WebAssembly, timings
```

## Tuning

```sh
uv run rl.py sweep flagstaff --sweep.max_runs=60 --base.checkpoint_interval=0
uv run rl.py best flagstaff      # top trials and their flags
```

Ranges are the `[sweep.*]` sections in `config/flagstaff.ini`.

## Files

| Path | Purpose |
|---|---|
| `rl.py` | Builds the binaries and wraps training, eval, inference, sweeps, plots and tests |
| `ocean/flagstaff/` | The driving environment ([details](ocean/flagstaff/README.md)) |
| `live/` | WebAssembly build of the environment and inference for the game |
| `env/flagstaff/` | C port of the car physics and the exported course |
| `ocean/breakout/` | Breakout, kept as a quick check that the trainer works |
| `config/*.ini` | Trainer defaults and per-env hyperparameters |
| `src/pufferl.cu` | Trainer loop, vectorized envs, checkpoints, sweep driver |
| `src/algo.cu` | Policy network (MinGRU), PPO loss, Muon optimizer |
| `src/protein.cu` | Protein hyperparameter optimizer |
| `src/pufferenv.h`, `src/ini.h` | Environment interface and config parser |
| `src/puffercpu.c` | CPU inference and trajectory recording |

Changes from upstream PufferLib: raylib rendering, NCCL multi-GPU and custom
encoders are removed. Added: a full-resolution JSONL log, headless CPU
inference, and env settings declared in code through `puf_env_defaults`.

## Adding an environment

Add `ocean/<env>/<env>.h` and `config/<env>.ini`, following `ocean/breakout/breakout.h`.
The header is compiled as C++17 by nvcc and as C for inference. An optional
`<env>.cu` is selected with `--cu`. To record a custom trajectory, define
`PUF_HAS_TRACE` and `void puf_trace(Env* env, FILE* fp, int step)`; `step < 0`
writes the header, and later calls happen before each step with that step's action set.
