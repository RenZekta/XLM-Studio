# Writes the fake models folder and llama.cpp engine the UI rig runs against.
#   python3 fake-data.py <dir>        (needs: pip install gguf numpy)
import os
import sys

import gguf
import numpy as np

root = sys.argv[1]
model_dir = f'{root}/models/Qwen3-30B-A3B'
os.makedirs(model_dir, exist_ok=True)


def finish(w):
    w.write_header_to_file()
    w.write_kv_data_to_file()
    w.write_tensors_to_file()
    w.close()


w = gguf.GGUFWriter(f'{model_dir}/Qwen3-30B-A3B-Q4_K_M.gguf', 'qwen3moe')
w.add_name('Qwen3-30B-A3B')
w.add_block_count(4)
w.add_context_length(40960)
w.add_embedding_length(64)
w.add_feed_forward_length(128)
w.add_head_count(4)
w.add_head_count_kv(2)
w.add_expert_count(8)
w.add_expert_used_count(2)
w.add_expert_feed_forward_length(32)
w.add_layer_norm_rms_eps(1e-6)
w.add_file_type(15)
w.add_tensor('token_embd.weight', np.zeros((64, 32), dtype=np.float32))
finish(w)

# A model with a per-layer token embedding table (the n-gram table): 64 MiB of weights and a 256 MiB table.
ple_dir = f'{root}/models/Gemma-PLE-Test'
os.makedirs(ple_dir, exist_ok=True)
p = gguf.GGUFWriter(f'{ple_dir}/Gemma-PLE-Test-F32.gguf', 'llama')
p.add_name('Gemma-PLE-Test')
p.add_block_count(4)
p.add_context_length(8192)
p.add_embedding_length(64)
p.add_feed_forward_length(128)
p.add_head_count(4)
p.add_head_count_kv(2)
p.add_file_type(0)
p.add_tensor('token_embd.weight', np.zeros((64, 32), dtype=np.float32))
p.add_tensor('blk.0.attn_q.weight', np.zeros((4096, 4096), dtype=np.float32))
p.add_tensor('per_layer_token_embd.weight', np.zeros((4096, 16384), dtype=np.float32))
finish(p)

# Two projectors (the better one is picked by default) and two draft sidecars.
for name in ('mmproj-Qwen3-F16.gguf', 'mmproj-Qwen3-BF16.gguf'):
    m = gguf.GGUFWriter(f'{model_dir}/{name}', 'clip')
    m.add_name('mmproj')
    m.add_tensor('v.weight', np.zeros((16, 16), dtype=np.float32))
    finish(m)
for name in ('Qwen3-30B-A3B-eagle3.gguf', 'Qwen3-30B-A3B-dspark2.gguf'):
    d = gguf.GGUFWriter(f'{model_dir}/{name}', 'llama')
    d.add_name('draft')
    d.add_block_count(1)
    d.add_context_length(4096)
    d.add_embedding_length(16)
    d.add_head_count(2)
    d.add_head_count_kv(2)
    d.add_feed_forward_length(32)
    d.add_tensor('token_embd.weight', np.zeros((16, 16), dtype=np.float32))
    finish(d)

engine = f'{root}/engines/llama.cpp/b9000'
os.makedirs(engine, exist_ok=True)
with open(f'{engine}/llama-server', 'w') as f:
    f.write('''#!/bin/sh
if [ "$1" = "--version" ]; then echo "version: 9000 (abcdef0)"; echo "built with gcc for Linux x86_64"; exit 0; fi
if [ "$1" = "--list-devices" ]; then
  echo "Available devices:"
  echo "  CUDA0: Fake GPU 0 (24000 MiB, 20000 MiB free)"
  echo "  CUDA1: Fake GPU 1 (24000 MiB, 20000 MiB free)"
  exit 0
fi
sleep 600
''')
os.chmod(f'{engine}/llama-server', 0o755)
os.makedirs(f'{root}/templates', exist_ok=True)
