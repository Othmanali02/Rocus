#!/usr/bin/env bash
# Rebuilds everything the measure/ scripts need. Run from anywhere:
#   ./tools/benchmarks/setup.sh          (ROCUS_REPO defaults to this repo)
set -euo pipefail
cd "$(dirname "$0")"
ROCUS_REPO="${ROCUS_REPO:-$(cd ../.. && pwd)}"

echo "== npm deps"
# --ignore-scripts: sharp (pulled in by Transformers.js, unused here) fails its install script on some systems
npm install --no-audit --no-fund --ignore-scripts

echo "== MiniLM-L6 (Xenova fp32 export, from an npm package that pins Hugging Face's file by sha256)"
# Why npm and not huggingface.co: the sandbox this was built in could only reach package registries.
# On a normal machine you can instead download onnx/model.onnx + tokenizer.json from
# https://huggingface.co/Xenova/all-MiniLM-L6-v2 into the same folder.
M=models/Xenova/all-MiniLM-L6-v2
mkdir -p "$M/onnx" .dl
if [ ! -f "$M/onnx/model.onnx" ]; then
  (cd .dl && npm pack @maycombhq/embed-model@2.0.0-beta.1 --silent >/dev/null && tar xzf maycombhq-embed-model-2.0.0-beta.1.tgz)
  echo "759c3cd2b7fe7e93933ad23c4c9181b7396442a2ed746ec7c1d46192c469c46e  .dl/package/model.onnx" | sha256sum -c -
  echo "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0  .dl/package/tokenizer.json" | sha256sum -c -
  cp .dl/package/model.onnx "$M/onnx/model.onnx"
  cp .dl/package/tokenizer.json "$M/tokenizer.json"
fi
cat > "$M/config.json" <<'J'
{"architectures":["BertModel"],"model_type":"bert","hidden_size":384,"num_attention_heads":12,"num_hidden_layers":6,"intermediate_size":1536,"max_position_embeddings":512,"vocab_size":30522,"type_vocab_size":2,"hidden_act":"gelu","layer_norm_eps":1e-12,"pad_token_id":0}
J
cat > "$M/tokenizer_config.json" <<'J'
{"tokenizer_class":"BertTokenizer","do_lower_case":true,"model_max_length":512,"cls_token":"[CLS]","sep_token":"[SEP]","pad_token":"[PAD]","unk_token":"[UNK]","mask_token":"[MASK]","strip_accents":null,"tokenize_chinese_chars":true,"clean_up_tokenization_spaces":true}
J

echo "== Reuters-21578 (NLTK mirror). Research-use licence: never commit or publish the text."
mkdir -p data
if [ ! -d data/reuters ]; then
  curl -sSL -o data/reuters.zip https://raw.githubusercontent.com/nltk/nltk_data/gh-pages/packages/corpora/reuters.zip
  (cd data && unzip -q reuters.zip)
fi

echo "== Rocus's own utils.js (cosineSimilarity, topicsMatch, averageEmbeddings), with the Vue store import stubbed"
sed 's#^import { store } from "../../router/store";#const store = {};#' \
  "$ROCUS_REPO/src/composables/graphNode/utils.js" > rocus_utils.mjs
echo "   from $(git -C "$ROCUS_REPO" rev-parse --short HEAD 2>/dev/null || echo 'unknown commit')"

echo "== sanity check (expect roughly eat/bread 0.755, eat/baby -0.105, eat/horse 0.247)"
node sanity.mjs
echo "Done. Next: node embed.mjs && node cluster_growth.mjs && node --expose-gc --max-old-space-size=6000 index_cost.mjs"
