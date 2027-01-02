# Run from rl/env/flagstaff:  make -f tools/Makefile validate bench
CC ?= cc
CFLAGS ?= -O2 -Wall
SRC = fs_physics.h fs_course_impl.h fs_car_impl.h
OUT ?= /tmp/fs_build

.PHONY: validate bench export record
validate: $(OUT)/validate
	$(OUT)/validate course.bin tools/traces.bin
bench: $(OUT)/bench
	$(OUT)/bench course.bin tools/traces.bin
$(OUT)/%: tools/%.c $(SRC)
	mkdir -p $(OUT)
	$(CC) $(CFLAGS) $< -lm -o $@
# Regenerate from the TypeScript game (Node 26, pnpm install at repo root).
export:
	node tools/export.mjs
record:
	node tools/record.mjs
