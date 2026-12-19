# SPDX-License-Identifier: GPL-3.0-only
"""SMPTE ST 2084 (PQ) helpers. Exact 10-bit narrow-range code values for generated HDR patterns.

E' = ((c1 + c2*Y^m1) / (1 + c3*Y^m1))^m2, Y = nits / 10000
code10 = round(64 + 876 * E')   (narrow range: 64 = 0 nits, 940 = 10,000 nits)
"""
import numpy as np

M1 = 2610 / 16384
M2 = 2523 / 4096 * 128
C1 = 3424 / 4096
C2 = 2413 / 4096 * 32
C3 = 2392 / 4096 * 32


def pq_encode(nits):
    y = np.clip(np.asarray(nits, dtype=np.float64) / 10000.0, 0, 1)
    ym = y ** M1
    return ((C1 + C2 * ym) / (1 + C3 * ym)) ** M2


def pq_decode(e):
    e = np.clip(np.asarray(e, dtype=np.float64), 0, 1)
    ep = e ** (1 / M2)
    return 10000.0 * (np.maximum(ep - C1, 0) / (C2 - C3 * ep)) ** (1 / M1)


def code10(nits):
    """Narrow-range 10-bit code value for a luminance in nits."""
    return np.rint(64 + 876 * pq_encode(nits)).astype(np.int64)


def nits_of_code10(code):
    return pq_decode((np.asarray(code, dtype=np.float64) - 64) / 876)


if __name__ == '__main__':
    for n in (0, 100, 200, 400, 600, 800, 1000, 1500, 2000, 4000, 10000):
        c = int(code10(n))
        print(f'{n:>6} nits -> E\'={float(pq_encode(n)):.6f} -> code {c} (decodes to {float(nits_of_code10(c)):.2f} nits)')
