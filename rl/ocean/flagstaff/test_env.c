/* test_env.c - Smoke test of the PufferLib adapter. Run from rl/. */
#include <assert.h>
#include "flagstaff.h"

int main(int argc, char **argv) {
    Ini ini;
    memset(&ini, 0, sizeof(ini));
    puf_ini_load_env(&ini, "flagstaff", 0, NULL);
    Dict *kw = puf_ini_section(&ini, "env", 0);
#define FSE_CHECK(T, n, d) assert(dict_find(kw, #n));
    FS_CONFIG_FIELDS(FSE_CHECK)
#undef FSE_CHECK
    /* State entries cover every index exactly once. */
    int next = 0;
#define FSO_CHECK(name, i, n, b, s, lo, hi) assert(i == next); next += n;
    FS_STATE(FSO_CHECK)
    assert(next == FS_OBS_SIZE && FSO_AHEAD + FS_NUM_LOOKAHEAD * FS_LOOKAHEAD_FEATS == FS_OBS_SIZE);
    dict_set(kw, "eval_mode", 1);
    dict_set(kw, "scripted", 1);

    static float obs[OBS_SIZE], act[NUM_ATNS], rew, term;
    static unsigned char mask[ACT_SUM];
    Env *env = (Env *)calloc(1, sizeof(Env));
    puf_init(env, kw);
    Agent *a = &env->agents[0];
    a->observations = obs; a->actions = act; a->rewards = &rew; a->terminals = &term; a->action_mask = mask;
    puf_reset(env);
    const char *path = argc > 1 ? argv[1] : "trace_test.json";
    FILE *f = fopen(path, "w");
    assert(f);
    puf_trace(env, f, -1);
    int steps = 0;
    while (!term) {
        for (int i = 0; i < OBS_SIZE; i++) assert(obs[i] >= -3 && obs[i] <= 3);
        assert(mask[0] && mask[3] && mask[6] && mask[8]);
        puf_trace(env, f, steps++);
        puf_step(env);
        assert(rew >= -1 && rew <= 1);
    }
    fclose(f);
    Dict out;
    memset(&out, 0, sizeof(out));
    puf_log(&env->log, &out);
    printf("outcome=%s steps=%d time=%.2f score=%.2f perf=%.3f episode_return=%.2f\n",
           fse_outcome_names[env->last_outcome], steps, dict_get(&out, "time_s"),
           dict_get(&out, "score"), dict_get(&out, "perf"), dict_get(&out, "episode_return"));
    assert(env->last_outcome == FSE_FINISHED);
    if (argc <= 1) remove(path);
    puf_close(env);
    free(env);
    return 0;
}
