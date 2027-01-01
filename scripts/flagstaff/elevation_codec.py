"""Losslessly pack the centimetre/decimetre grids for the web and Blender."""

import gzip
import zlib
from pathlib import Path

import numpy as np

PUBLIC = Path(__file__).resolve().parents[2] / "public/flagstaff"


def write_grid(path, data):
    # First differences on each axis leave zeros on planar slopes. uint16
    # modular arithmetic keeps even a jump at a cliff exactly reversible.
    delta = data.copy()
    delta[:, 1:] -= delta[:, :-1]
    delta[1:] -= delta[:-1]
    # Zigzag turns small negative numbers into small unsigned codes. Separate
    # their mostly zero high bytes so DEFLATE sees longer repeated sequences.
    sign = (delta.view("<i2") >> 15).astype("<u2")
    codes = ((delta << 1) ^ sign).astype("<u2")
    planes = codes.view("u1").reshape(-1, 2).T
    # The low plane has frequent small values but very few exact matches.
    # Prefer literal codes there and runs of zero in the high plane. Keep
    # the same gzip container for the browser's native DecompressionStream.
    encoder = zlib.compressobj(wbits=31, memLevel=9, strategy=zlib.Z_RLE)
    path.write_bytes(encoder.compress(planes.tobytes()) + encoder.flush())


def read_grid(grid):
    """Decode a grid to raw uint16 values. Apply grid offset and scale after sampling."""
    planes = np.frombuffer(gzip.decompress((PUBLIC / grid["packed"]).read_bytes()), "u1")
    lo, hi = planes.reshape(2, grid["height"], grid["width"])
    codes = lo | (hi.astype("u2") << 8)
    delta = (codes >> 1) ^ -(codes & 1)
    return delta.cumsum(axis=0, dtype="u2").cumsum(axis=1, dtype="u2")
