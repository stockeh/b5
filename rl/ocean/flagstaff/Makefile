# Build from rl/: make -C ocean/flagstaff
CC ?= cc
CFLAGS ?= -O2
DEPS = flagstaff_spec.h fs_env.h fs_driver.h $(wildcard ../../env/flagstaff/*.h)

baseline: baseline.c $(DEPS)
	$(CC) $(CFLAGS) -o $@ baseline.c -lm

# Needs pufferenv.h and ini.h in rl/src.
test_env: test_env.c flagstaff.h $(DEPS)
	$(CC) $(CFLAGS) -I../../src -DPUF_ENV_DEFAULTS -o $@ test_env.c -lm

test: test_env
	cd ../.. && ocean/flagstaff/test_env

clean:
	rm -f baseline test_env
