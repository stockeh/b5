# Flagstaff Road environment

Single-car time trial on Flagstaff Road. The physics and `course.bin` live in `rl/env/flagstaff/`.

| File | Contents |
|---|---|
| [`flagstaff_spec.h`](flagstaff_spec.h) | State, actions, masks, reward, termination, resets and settings |
| `fs_env.h` | Track table, episode struct, scripted gearbox, trajectory writer |
| `flagstaff.h` | PufferLib adapter and logged metrics |
| `fs_driver.h` | Scripted baseline driver |
| `baseline.c` | Standalone runner for the scripted and random drivers |
| `test_env.c` | Smoke test of the adapter |

## Baseline

From `rl/`:

```sh
cc -O2 -o build/baseline ocean/flagstaff/baseline.c -lm
build/baseline --trace ghost.json
build/baseline --policy random --train 200
build/baseline --set seg_end_pct=100
```

`--env.scripted=1` lets the scripted driver take over inside the trainer or `infer`.

## Trajectory

`puf_trace` writes ghost JSON with one frame per control step. Besides the pose,
each frame has `speed` (m/s), `gear`, `rpm`, `s` and `keys`, the `FS_KEY_*`
bitmask from `env/flagstaff/fs_physics.h`.
