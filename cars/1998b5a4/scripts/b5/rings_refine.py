"""Refit the A4 grille crest to the aligned S4's original four mounting sockets."""

import numpy as np
from parts import mat, mesh


def _sections(mesh):
    # Each chrome annulus in the FBX has 24 stations. Separate by connectivity,
    # since the overlapping rings share the same material as the grille bezel.
    from scipy.sparse import csr_matrix
    from scipy.sparse.csgraph import connected_components

    points = np.array([v.co[:] for v in mesh.vertices])
    edges = np.array([e.vertices[:] for e in mesh.edges])
    graph = csr_matrix((np.ones(len(edges)), edges.T), (len(points), len(points)))
    count, labels = connected_components(graph, directed=False)
    rings = [points[labels == i] for i in range(count)]
    rings = [p for p in rings if len(p) == 96 and abs(p[:, 1]).max() < 0.15]
    if len(rings) != 4:
        raise ValueError("Expected four 24-station rings on the aligned S4 grille")
    for ring in sorted(rings, key=lambda p: p[:, 1].mean()):
        _, y, z = (ring - ring.mean(axis=0)).T
        # Sort each section from the inner foot, across the two raised chrome
        # shoulders, to the outer foot. Correct for the inclination of the grille.
        station = np.rint(np.arctan2(z * 1.04, y) * 12 / np.pi).astype(int) % 24
        order = np.lexsort((np.hypot(y, z * 1.04), station))
        yield ring[order].reshape(24, 4, 3)


def _surface(section, index):
    # Preserve the donor's crown, grille rake and lateral sweep. The low
    # harmonics retain the subtle change of curvature beside the outer rings
    # and remove the facets in the original game mesh.
    def basis(t):
        a = t[:, None] * np.arange(1, 4)
        return np.column_stack((np.ones(len(t)), np.cos(a), np.sin(a)))

    a = np.arange(120) * (2 * np.pi / 120)
    controls = basis(a) @ np.linalg.pinv(basis(a[::5])) @ section.reshape(24, -1)
    inner, left, right, outer = controls.reshape(len(a), 4, 3).transpose(1, 0, 2)
    base = (inner + outer) * 0.5
    top = (left + right) * 0.5
    # Shallow relief alternates at each crossing. Leave the two free ends
    # alone and keep the base fixed against the donor's graphite carrier.
    relief = np.sin(2 * a) ** 7
    if index == 0:
        relief[np.cos(a) < 0] = 0
    if index == 3:
        relief[np.cos(a) > 0] = 0
    top[:, 0] += 0.00091 * relief

    # The real crest has a crowned front, rolled corners and a flared foot.
    # Normalized radial and axial offsets relative to the measured sections.
    shoulder = [
        (0.88, -0.118),
        (0.995, -0.068),
        (1.025, 0.024),
        (1.018, 0.154),
        (0.961, 0.395),
        (0.861, 0.614),
        (0.746, 0.764),
        (0.615, 0.873),
        (0.480, 0.941),
        (0.334, 0.979),
        (0.165, 1.002),
    ]
    profile = [(-r, h) for r, h in shoulder] + [(0, 1.009)] + shoulder[::-1]
    points = np.stack(
        [base + (outer - inner) * (0.5 * r) + (top - base) * h for r, h in profile],
        axis=1,
    )
    k = np.arange(len(a) * len(profile)).reshape(len(a), -1)
    j = np.roll(k, -1, axis=0)
    faces = np.stack((k, j, np.roll(j, -1, 1), np.roll(k, -1, 1)), axis=-1)
    return points.reshape(-1, 3), faces.reshape(-1, 4)


def grille_rings(source):
    """Build the four polished inserts from a copy of the S4 chrome assembly."""
    chrome = mat("Chrome", "#e6e8eb", 1, 0.112)
    for index, section in enumerate(_sections(source)):
        points, faces = _surface(section, index)
        yield mesh("B5 grille ring", points.tolist(), faces.tolist(), chrome)
