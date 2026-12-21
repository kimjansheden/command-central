/**
 * Embeds texts into unit-length vectors, in input order. `urgent` marks an
 * interactive query that a shared worker serves before bulk indexing.
 */
export type Embed = (
  texts: string[],
  urgent?: boolean,
) => Promise<Float32Array[]>;
export type Embedder = { embed: Embed; dispose: () => Promise<void> };

/**
 * IBM Granite Embedding 97M multilingual R2: Apache 2.0, trained on Swedish
 * and on code retrieval, 384 dimensions, CLS pooling and no query prefix. The
 * revision is pinned so a model update cannot silently mix vector spaces.
 */
export const EMBEDDING_MODEL = {
  id: 'ibm-granite/granite-embedding-97m-multilingual-r2',
  revision: '835ad14087e140460703cf0fae09f97d469d65c2',
  file: 'model_quint8_avx2',
  dimensions: 384,
  maxTokens: 512,
} as const;

/**
 * Loads the int8 model from `cacheDir`, downloading it there on first use.
 * ONNX Runtime runs on its own native threads, limited to `threads`, with the
 * memory arena off so idle memory returns to the system between batches.
 */
export async function createEmbedder(
  cacheDir: string,
  threads: number,
): Promise<Embedder> {
  const { AutoModel, AutoTokenizer, env } =
    await import('@huggingface/transformers');
  env.cacheDir = cacheDir;
  env.allowLocalModels = false;
  const options = { revision: EMBEDDING_MODEL.revision };
  const tokenizer = await AutoTokenizer.from_pretrained(
    EMBEDDING_MODEL.id,
    options,
  );
  const model = await AutoModel.from_pretrained(EMBEDDING_MODEL.id, {
    ...options,
    dtype: 'fp32',
    device: 'cpu',
    model_file_name: EMBEDDING_MODEL.file,
    session_options: {
      intraOpNumThreads: threads,
      interOpNumThreads: 1,
      enableCpuMemArena: false,
    },
  });
  return {
    async embed(texts) {
      if (texts.length === 0) return [];
      const inputs = tokenizer(texts, {
        padding: true,
        truncation: true,
        max_length: EMBEDDING_MODEL.maxTokens,
      });
      const output = (await model(inputs)) as {
        last_hidden_state: { data: Float32Array; dims: number[] };
      };
      const { data, dims } = output.last_hidden_state;
      const [count = 0, length = 0, width = 0] = dims;
      return Array.from({ length: count }, (_, index) =>
        unit(
          data.slice(index * length * width, index * length * width + width),
        ),
      );
    },
    dispose: async () => {
      await model.dispose();
    },
  };
}

/** CLS pooling is the first token; cosine similarity then reduces to a dot product. */
function unit(vector: Float32Array): Float32Array {
  let norm = 0;
  for (const value of vector) norm += value * value;
  norm = Math.sqrt(norm) || 1;
  return vector.map((value) => value / norm);
}

/**
 * Keeps one embedder alive while it is used and disposes it after `idleMs`
 * without calls, so neither the model nor a worker process stays resident.
 * A failed start is not cached; the next call tries again.
 */
export function idleReleased(
  start: () => Promise<Embedder>,
  idleMs: number,
): Embed {
  let current: Promise<Embedder> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let active = 0;
  return async (texts, urgent) => {
    clearTimeout(timer);
    active += 1;
    current ??= start();
    const running = current;
    try {
      return await (await running).embed(texts, urgent);
    } catch (error) {
      if (current === running) current = undefined;
      throw error;
    } finally {
      active -= 1;
      if (active === 0)
        timer = setTimeout(() => {
          const stale = current;
          current = undefined;
          void stale?.then((embedder) => embedder.dispose()).catch(() => {});
        }, idleMs).unref();
    }
  };
}
