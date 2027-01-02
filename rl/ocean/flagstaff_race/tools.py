"""Prepare a racing run.

  python ocean/flagstaff_race/tools.py warm SOLO.bin RACE.bin
      Widen a solo checkpoint for the racing state. New input weights are 0,
      so the widened policy starts out driving exactly like the solo one.
  python ocean/flagstaff_race/tools.py replay TRACE.json OUT.rep
      Convert a recorded ghost drive into a replay opponent.
"""
import json, struct, sys
from array import array

H, SOLO, RACE = 128, 46, 54

def warm(src, dst):
    w = array('f'); w.frombytes(open(src, 'rb').read())
    out = array('f')
    for r in range(H):
        out.extend(w[r * SOLO:(r + 1) * SOLO]); out.extend([0.0] * (RACE - SOLO))
    out.extend(w[H * SOLO:])
    open(dst, 'wb').write(out.tobytes())

def replay(src, dst):
    t = json.load(open(src))
    cols = [t['fields'].index(k) for k in ('x', 'y', 'z', 'yaw', 'pitch', 'roll', 's')]
    with open(dst, 'wb') as f:
        for row in t['frames']:
            f.write(struct.pack('<7f', *(row[c] for c in cols)))

if __name__ == '__main__':
    {'warm': warm, 'replay': replay}[sys.argv[1]](*sys.argv[2:])
