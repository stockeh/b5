# Flagstaff racing

One learner races one other car with collisions. The learner starts in the left
lane, beside the opponent in the player's lane. State, reward and the opponent
mix are defined in [`../flagstaff/flagstaff_spec.h`](../flagstaff/flagstaff_spec.h).

## Setup

Put opponents in `rl/opponents/flagstaff_race/`:

| File | Opponent |
|---|---|
| `easy.bin`, `hard.bin` | Named solo checkpoints |
| `pool*.bin` | Any other 128 × 3 checkpoints |
| `*.rep` | Recorded drives, converted with `tools.py replay` |

## Train

From `rl/`, warm-start from a solo checkpoint. Use the hard checkpoint the same way.

```sh
python3 ocean/flagstaff_race/tools.py replay hard.json opponents/flagstaff_race/hard.rep
mkdir -p checkpoints/init
python3 ocean/flagstaff_race/tools.py warm easy.bin checkpoints/init/easy.bin
uv run rl.py train flagstaff_race --base.run_id=easy \
    --base.load_model_path=checkpoints/init/easy.bin
```

Add `--base.freeze_inputs=46` to train only the 8 opponent inputs and the value head.

`config/flagstaff_race.ini` turns on overtaking practice: a passing reward
(`w_pass`), scripted opponents at six paces (`opp_scripted`), more starts
behind the opponent (`race_behind`) and some starts far behind it (`race_far`).
Drop that block to get the original setup back. `passes` and `passed` count
overtakes.

## Evaluate

```sh
uv run rl.py infer flagstaff_race CKPT --env.eval_mode=1 --episodes=10 --trace=race.json
```

Set the `opp_*` weights to choose opponents, e.g. `--env.opp_hard=1` with the
others at 0. The trace is ordinary ghost JSON for the learner, with the
opponent in `opp_*` columns.
