# Flagstaff physics tools

From `rl/env/flagstaff`:

    make -f tools/Makefile validate   # replay recorded TypeScript traces
    make -f tools/Makefile bench      # single-core throughput
    make -f tools/Makefile export     # regenerate course.bin (Node 26)
    make -f tools/Makefile record     # regenerate tools/traces.bin (Node 26)

`course.bin` holds the route, crossfall, side-road meshes, terrain within about
40 m of the road and static obstacles. The loader rebuilds the main road mesh.
