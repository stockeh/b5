// Vendored from PufferLib 5.0 @ 64e4570 (MIT, see LICENSE).
// b5 changes: unused layers removed, headless eval loop with trajectory output.
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
#include <stdio.h>
#include <stdlib.h>
#include <stdbool.h>
#include <string.h>
#include <math.h>
#include <assert.h>
#include <sys/stat.h>
#include <dirent.h>
#include <time.h>

// File format: flat fp32 tensors.
typedef struct Weights {
    float* data;
    int size;
    int idx;
} Weights;

Weights* load_weights(const char* filename) {
    FILE* file = fopen(filename, "rb");
    if (!file) {
        return NULL;
    }
    fseek(file, 0, SEEK_END);
    long file_size = ftell(file);
    rewind(file);
    size_t num_weights = file_size / sizeof(float);
    // +7 pad so 8-float-aligned bf16 reads never go past the buffer.
    Weights* weights = calloc(1, sizeof(Weights) + (num_weights + 7)*sizeof(float));
    weights->data = (float*)(weights + 1);
    size_t read_size = fread(weights->data, sizeof(float), num_weights, file);
    fclose(file);
    if (read_size != num_weights) {
        perror("Error reading file");
    }
    weights->size = num_weights + 7;
    weights->idx = 0;
    return weights;
}

float* get_weights(Weights* weights, int num_weights) {
    float* data = &weights->data[weights->idx];
    weights->idx += num_weights;
    assert(weights->idx <= weights->size);
    return data;
}

// Advances index to next 8-float (16-byte) boundary after reading, matching
// the native backend's Allocator which aligns to 16 bytes with bf16 params.
float* get_weights_aligned(Weights* weights, int num_weights) {
    float* data = &weights->data[weights->idx];
    weights->idx += num_weights;
    weights->idx = (weights->idx + 7) & ~7;
    assert(weights->idx <= weights->size);
    return data;
}

float _sigmoid(float x) {
    return 1.0f / (1.0f + expf(-x));
}

double _randn(double mean, double std) {
    static int has_spare = 0;
    static double spare;

    if (has_spare) {
        has_spare = 0;
        return mean + std * spare;
    }

    has_spare = 1;
    double u, v, s;
    do {
        u = 2.0 * rand() / RAND_MAX - 1.0;
        v = 2.0 * rand() / RAND_MAX - 1.0;
        s = u * u + v * v;
    } while (s >= 1.0 || s == 0.0);

    s = sqrt(-2.0 * log(s) / s);
    spare = v * s;
    return mean + std * (u * s);
}

void _gaussian_sample(float* input, float* log_std, float* output, int batch_size, int num_actions) {
    for (int b = 0; b < batch_size; b++) {
        // +1 skips the value head fused into the decoder output
        int in_adr = b * (num_actions + 1);
        for (int a = 0; a < num_actions; a++) {
            int out_adr = b * num_actions + a;
            float mean = input[in_adr + a];
            float std = expf(log_std[a]);
            output[out_adr] = _randn(mean, std);
        }
    }
}

// hard=1: argmax; hard=0: softmax sample. +1 on in_adr skips fused value head.
// mask is optional (batch * atn_sum); NULL means every logit is legal.
void _multidiscrete(float* input, float* output, int batch_size, int logit_sizes[],
        int num_actions, int hard, const unsigned char* mask) {
    int atn_sum = 0;
    for (int a = 0; a < num_actions; a++) {
        atn_sum += logit_sizes[a];
    }
    for (int b = 0; b < batch_size; b++) {
        int in_adr = b * (atn_sum + 1);
        int mask_adr = b * atn_sum;
        for (int a = 0; a < num_actions; a++) {
            int out_adr = b * num_actions + a;
            int n = logit_sizes[a];
            const unsigned char* head_mask = mask ? mask + mask_adr : NULL;
            output[out_adr] = 0.0f;
            int first = -1;
            for (int i = 0; i < n; i++) {
                if (!head_mask || head_mask[i]) {
                    first = i;
                    break;
                }
            }
            if (first < 0) {
                in_adr += n;
                mask_adr += n;
                continue;
            }
            if (hard) {
                float max_logit = input[in_adr + first];
                output[out_adr] = first;
                for (int i = first + 1; i < n; i++) {
                    if (head_mask && !head_mask[i]) {
                        continue;
                    }
                    float out = input[in_adr + i];
                    if (out > max_logit) {
                        max_logit = out;
                        output[out_adr] = i;
                    }
                }
            } else {
                float max_logit = input[in_adr + first];
                for (int i = first + 1; i < n; i++) {
                    if ((!head_mask || head_mask[i]) &&
                            input[in_adr + i] > max_logit) {
                        max_logit = input[in_adr + i];
                    }
                }
                float logit_exp_sum = 0.0f;
                for (int i = 0; i < n; i++) {
                    if (!head_mask || head_mask[i]) {
                        logit_exp_sum += expf(input[in_adr + i] - max_logit);
                    }
                }
                float prob = rand() / (float)RAND_MAX;
                float logit_prob = 0.0f;
                output[out_adr] = first;
                for (int i = 0; i < n; i++) {
                    if (head_mask && !head_mask[i]) {
                        continue;
                    }
                    logit_prob += expf(input[in_adr + i] - max_logit) / logit_exp_sum;
                    if (prob < logit_prob) {
                        output[out_adr] = i;
                        break;
                    }
                }
            }
            in_adr += n;
            mask_adr += n;
        }
    }
}

// User API. Provided to help organize layers
typedef struct Linear {
    float* output;
    float* weights;
    int batch_size;
    int input_dim;
    int output_dim;
} Linear;

Linear* make_linear(Weights* weights, int batch_size, int input_dim, int output_dim) {
    size_t buffer_size = batch_size*output_dim*sizeof(float);
    Linear* layer = calloc(1, sizeof(Linear) + buffer_size);
    *layer = (Linear){
        .output = (float*)(layer + 1),
        .weights = get_weights_aligned(weights, output_dim*input_dim),
        .batch_size = batch_size,
        .input_dim = input_dim,
        .output_dim = output_dim,
    };
    return layer;
}

void linear(Linear* layer, float* input) {
    for (int b = 0; b < layer->batch_size; b++) {
        for (int o = 0; o < layer->output_dim; o++) {
            float sum = 0.0f;
            for (int i = 0; i < layer->input_dim; i++)
                sum += input[b*layer->input_dim + i] * layer->weights[o*layer->input_dim + i];
            layer->output[b*layer->output_dim + o] = sum;
        }
    }
}

typedef struct Multidiscrete {
    int batch_size;
    int logit_sizes[32];
    int num_actions;
} Multidiscrete;

Multidiscrete* make_multidiscrete(int batch_size, int logit_sizes[], int num_actions) {
    Multidiscrete* layer = calloc(1, sizeof(Multidiscrete));
    layer->batch_size = batch_size;
    layer->num_actions = num_actions;
    memcpy(layer->logit_sizes, logit_sizes, num_actions*sizeof(int));
    return layer;
}

void multidiscrete(Multidiscrete* layer, float* input, float* output, int hard,
        const unsigned char* mask) {
    _multidiscrete(input, output, layer->batch_size, layer->logit_sizes,
        layer->num_actions, hard, mask);
}

// MinGRU: inference-only single-step recurrent layer.
// Matches the fused gate + highway connection in models.cu mingru_gate kernel.
// Each layer has a bias-free projection (hidden -> 3*hidden).
// State layout: (num_layers, batch_size, hidden_size).
typedef struct MinGRU {
    float* state;    // (num_layers, batch_size, hidden_size) - persists across steps
    float* output;   // (batch_size, hidden_size)
    Linear** proj;   // [num_layers], each projects hidden -> 3*hidden
    int batch_size;
    int hidden_size;
    int num_layers;
} MinGRU;

MinGRU* make_mingru(Weights* weights, int batch_size, int hidden_size, int num_layers) {
    MinGRU* layer = calloc(1, sizeof(MinGRU));
    layer->state = calloc(num_layers * batch_size * hidden_size, sizeof(float));
    layer->output = calloc(batch_size * hidden_size, sizeof(float));
    layer->proj = calloc(num_layers, sizeof(Linear*));
    layer->batch_size  = batch_size;
    layer->hidden_size = hidden_size;
    layer->num_layers  = num_layers;
    for (int l = 0; l < num_layers; l++) {
        layer->proj[l] = make_linear(weights, batch_size, hidden_size, 3 * hidden_size);
    }
    return layer;
}

void mingru(MinGRU* layer, float* input) {
    int B = layer->batch_size;
    int H = layer->hidden_size;
    float* x = input;
    for (int l = 0; l < layer->num_layers; l++) {
        float* state_l = layer->state + l * B * H;
        linear(layer->proj[l], x);
        float* combined = layer->proj[l]->output;
        for (int b = 0; b < B; b++) {
            float* cb = combined + b * 3 * H;
            float* sb = state_l + b * H;
            float* xb = x + b * H;
            float* ob = layer->output + b * H;
            for (int h = 0; h < H; h++) {
                float hidden     = cb[h];
                float gate       = cb[H + h];
                float hw         = cb[2*H + h];
                float s          = sb[h];
                float gate_s     = _sigmoid(gate);
                float h_tilde    = (hidden >= 0.0f) ? hidden + 0.5f : _sigmoid(hidden);
                float mingru_out = s + gate_s * (h_tilde - s);
                float hw_s       = _sigmoid(hw);
                ob[h] = hw_s * mingru_out + (1.0f - hw_s) * xb[h];
                sb[h] = mingru_out;
            }
        }
        x = layer->output;
    }
}

void free_mingru(MinGRU* layer) {
    for (int l = 0; l < layer->num_layers; l++) free(layer->proj[l]);
    free(layer->state);
    free(layer->output);
    free(layer->proj);
    free(layer);
}

// Trainer zero_term_state: clear carry before encoding a post-terminal obs.
void mingru_zero_term(MinGRU* layer, const float* terminals) {
    int B = layer->batch_size;
    int H = layer->hidden_size;
    for (int b = 0; b < B; b++) {
        if (terminals[b] <= 0.5f) {
            continue;
        }
        for (int l = 0; l < layer->num_layers; l++) {
            memset(layer->state + (l * B + b) * H, 0, H * sizeof(float));
        }
    }
}

// PufferNet: default policy matching the native backend Arch in algo.cu.
// Architecture: Linear encoder -> N x MinGRU -> Linear decoder (fused value).
// Weight file order (matches weights_create reg_params call order):
//   encoder weight (hidden_dim x input_dim)
//   decoder weight ((atn_sum+1) x hidden_dim, last output is value)
//   decoder logstd (1 x num_actions) IF continuous
//   mingru weights[0..num_layers-1] (3*hidden_dim x hidden_dim each)
typedef struct PufferNet {
    int num_agents;
    float* obs;
    Linear* encoder;
    MinGRU* mingru;
    Linear* decoder;   // output_dim = atn_sum+1; last element is value
    float* log_std;
    int is_continuous;
    int num_actions;
    Multidiscrete* multidiscrete;
} PufferNet;

PufferNet* make_puffernet(Weights* weights, int num_agents, int input_dim,
        int hidden_dim, int num_layers, int logit_sizes[], int num_actions) {
    PufferNet* net = calloc(1, sizeof(PufferNet));
    net->num_agents = num_agents;
    net->obs = calloc(num_agents * input_dim, sizeof(float));
    int atn_sum = 0;
    int is_continuous = 1;
    for (int i = 0; i < num_actions; i++) {
        atn_sum += logit_sizes[i];
        if (logit_sizes[i] != 1) is_continuous = 0;
    }
    net->is_continuous = is_continuous;
    net->num_actions = num_actions;

    net->encoder = make_linear(weights, num_agents, input_dim, hidden_dim);
    net->decoder = make_linear(weights, num_agents, hidden_dim, atn_sum + 1);
    if (net->is_continuous) {
        net->log_std = get_weights_aligned(weights, num_actions);
    }
    net->mingru  = make_mingru(weights, num_agents, hidden_dim, num_layers);
    if (!net->is_continuous) {
        net->multidiscrete = make_multidiscrete(num_agents, logit_sizes, num_actions);
    }
    return net;
}

void _gaussian_mean(float* input, float* output, int batch_size, int num_actions) {
    for (int b = 0; b < batch_size; b++) {
        // +1 skips the value head fused into the decoder output
        int in_adr = b * (num_actions + 1);
        for (int a = 0; a < num_actions; a++)
            output[b * num_actions + a] = input[in_adr + a];
    }
}

void forward_puffernet(PufferNet* net, float* observations, float* actions,
        const unsigned char* mask, const float* terminals) {
    mingru_zero_term(net->mingru, terminals);
    linear(net->encoder, observations);
    mingru(net->mingru, net->encoder->output);
    linear(net->decoder, net->mingru->output);
    if (net->is_continuous) {
        _gaussian_mean(net->decoder->output, actions, net->num_agents, net->num_actions);
    } else {
        multidiscrete(net->multidiscrete, net->decoder->output, actions, 0, mask);
    }
}

void free_puffernet(PufferNet* net) {
    free(net->obs);
    free(net->encoder);
    free(net->decoder);
    free_mingru(net->mingru);
    free(net->multidiscrete);
    free(net);
}

// b5: live/live.c reuses the layers above without the command-line loop.
#ifndef PUFFERCPU_NO_MAIN
#ifndef ENV_HEADER
#error "ENV_HEADER required for PUFFERCPU_EVAL_MAIN"
#endif

#include ENV_HEADER

static int puf_align8(int n) {
    return (n + 7) & ~7;
}

static int puffernet_weight_count(int input_dim, int hidden, int layers,
        const int act_sizes[], int num_actions) {
    int atn_sum = 0;
    int continuous = 1;
    for (int i = 0; i < num_actions; i++) {
        atn_sum += act_sizes[i];
        if (act_sizes[i] != 1) {
            continuous = 0;
        }
    }
    int n = 0;
    n = puf_align8(n + hidden * input_dim);
    n = puf_align8(n + (atn_sum + 1) * hidden);
    if (continuous) {
        n = puf_align8(n + num_actions);
    }
    for (int l = 0; l < layers; l++) {
        n = puf_align8(n + 3 * hidden * hidden);
    }
    return n;
}

#ifndef PUF_HAS_TRACE
// Generic CSV trace: one row per step with the state the policy acted on.
void puf_trace(Env* env, FILE* fp, int step) {
    Agent* a = &env->agents[0];
    if (step < 0) {
        fprintf(fp, "step");
        for (int i = 0; i < NUM_ATNS; i++) fprintf(fp, ",a%d", i);
        for (int i = 0; i < OBS_SIZE; i++) fprintf(fp, ",o%d", i);
        fprintf(fp, "\n");
        return;
    }
    fprintf(fp, "%d", step);
    for (int i = 0; i < NUM_ATNS; i++) fprintf(fp, ",%g", a->actions[i]);
    for (int i = 0; i < OBS_SIZE; i++) fprintf(fp, ",%g", (float)a->observations[i]);
    fprintf(fp, "\n");
}
#endif

static const char* flag_value(const char* arg, const char* name) {
    size_t n = strlen(name);
    return strncmp(arg, name, n) == 0 && arg[n] == '=' ? arg + n + 1 : NULL;
}

// usage: BIN MODEL.bin [--episodes=N] [--max-steps=N] [--greedy] [--trace=PATH]
//        [--seed=N] [--section.key=value ...]
// Runs episodes one after another at the training step rate. The trace holds
// the first episode only.
int main(int argc, char** argv) {
    if (argc < 2) {
        fprintf(stderr, "usage: %s MODEL.bin [--episodes=N] [--max-steps=N] "
            "[--greedy] [--trace=PATH] [--seed=N] [--section.key=value ...]\n", argv[0]);
        return 1;
    }
    int episodes = 1;
    long max_steps = 1000000;
    int greedy = 0;
    unsigned int seed = 0;
    const char* trace_path = NULL;
    char* ini_argv[argc];
    int ini_argc = 0;
    for (int i = 2; i < argc; i++) {
        const char* v;
        if ((v = flag_value(argv[i], "--episodes"))) episodes = atoi(v);
        else if ((v = flag_value(argv[i], "--max-steps"))) max_steps = atol(v);
        else if ((v = flag_value(argv[i], "--trace"))) trace_path = v;
        else if ((v = flag_value(argv[i], "--seed"))) seed = atoi(v);
        else if (strcmp(argv[i], "--greedy") == 0) greedy = 1;
        else ini_argv[ini_argc++] = argv[i];
    }
    srand(seed);
    Ini ini = {0};
    puf_ini_load_env(&ini, PUFFER_ENV_NAME, ini_argc, ini_argv);

    int act_sizes[] = ACT_SIZES;
    int hidden = puf_ini_get(&ini, "policy", "hidden_size");
    int layers = puf_ini_get(&ini, "policy", "num_layers");
    Weights* weights = load_weights(argv[1]);
    if (!weights) {
        fprintf(stderr, "could not open checkpoint %s\n", argv[1]);
        return 1;
    }
    int have = weights->size - 7;
    int need = puffernet_weight_count(OBS_SIZE, hidden, layers, act_sizes, NUM_ATNS);
    if (need - have > 7 || have > need) {
        fprintf(stderr, "checkpoint has %d weights, expected %d "
            "(obs=%d hidden=%d layers=%d)\n", have, need, OBS_SIZE, hidden, layers);
        return 1;
    }

    Env env = {0};
    env.rng = seed;
    puf_init(&env, puf_ini_section(&ini, "env", 0));
    assert(env.num_agents == 1);
    int act_n = 0;
    for (int i = 0; i < NUM_ATNS; i++) act_n += act_sizes[i];
    obs_t* obs = calloc(OBS_SIZE, sizeof(obs_t));
    float* obs_f = calloc(OBS_SIZE, sizeof(float));
    float* actions = calloc(NUM_ATNS, sizeof(float));
    float reward = 0, terminal = 0;
    unsigned char* mask = malloc(act_n);
    memset(mask, 1, act_n);
    env.agents[0] = (Agent){.observations = obs, .actions = actions,
        .rewards = &reward, .terminals = &terminal, .action_mask = mask};
    puf_reset(&env);
    PufferNet* net = make_puffernet(weights, 1, OBS_SIZE, hidden, layers,
        act_sizes, NUM_ATNS);

    FILE* trace = NULL;
    if (trace_path) {
        trace = fopen(trace_path, "w");
        assert(trace && "could not open trace file");
        puf_trace(&env, trace, -1);
    }
    double total_return = 0;
    long total_steps = 0;
    for (int e = 0; e < episodes; e++) {
        for (long t = 0; t < max_steps; t++) {
            for (int i = 0; i < OBS_SIZE; i++) obs_f[i] = obs[i];
            forward_puffernet(net, obs_f, actions, mask, &terminal);
            if (greedy && !net->is_continuous) {
                multidiscrete(net->multidiscrete, net->decoder->output, actions, 1, mask);
            }
            if (trace) puf_trace(&env, trace, t);
            reward = 0;
            terminal = 0;
            puf_step(&env);
            total_return += reward;
            total_steps++;
            if (terminal > 0.5f) break;
        }
        if (trace) {
            fclose(trace);
            trace = NULL;
        }
        if (terminal <= 0.5f) {
            puf_reset(&env);
            terminal = 1;
        }
    }

    printf("{\"env\":\"%s\",\"episodes\":%d,\"steps\":%.1f,\"episode_return\":%.6f",
        PUFFER_ENV_NAME, episodes, (double)total_steps / episodes,
        total_return / episodes);
    float n = env.log.n;
    printf(",\"finished\":%.0f", n);
    if (n > 0) {
        Log avg = env.log;
        for (size_t i = 0; i < sizeof(Log) / sizeof(float); i++) ((float*)&avg)[i] /= n;
        Dict out = {0};
        puf_log(&avg, &out);
        for (int i = 0; i < out.size; i++) {
            if (strcmp(out.items[i].key, "n") != 0 &&
                    strcmp(out.items[i].key, "episode_return") != 0) {
                printf(",\"%s\":%.6f", out.items[i].key, out.items[i].value);
            }
        }
    }
    printf("}\n");
    puf_close(&env);
    return 0;
}
#endif
