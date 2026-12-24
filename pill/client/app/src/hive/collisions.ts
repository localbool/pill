// The hub's look-alike matcher, mirrored in the web client (Hive Mind v2 legibility): a Discussion's provenance chips
// (`provenance.ts`) tell which sibling decisions bear on it by it. As the hub's (`pill/crates/hub/src/collision.rs`,
// HM-7): the same stopwords and words, the same smoothed IDF weighing among the texts compared at once, the same
// thresholds (a Jaccard of 0.35 or a containment of 0.5, at least two shared words, three for a long text by containment
// alone), and the same code guard, so `HM-4a Step 2 Review 1` and `HM-7 Step 2 Review 1` among other wave steps are
// never alike.
//
// Pure: no page, no store. (The sidebar's Discussion overlap cue, and the decision matching it alone used, were removed
// with it: owner directive, 2026-12-19. So were the "Similar ask" cues on the Inbox and an ask, and the ask matching
// they alone used: owner directive, 2026-12-23. The hub still tells agents of alike asks.)

/** Words too common to say two texts are about the same thing: the hub's list (`collision.rs` STOPWORDS). */
export const STOPWORDS: ReadonlySet<string> = new Set([
  "the", "and", "for", "are", "but", "not", "you", "your", "yours", "with", "this", "that", "these", "those", "from", "into", "onto", "over", "under", "about", "after", "before", "then",
  "than", "them", "they", "their", "there", "here", "what", "when", "where", "which", "while", "who", "whom", "whose", "why", "how", "all", "any", "both", "each", "few", "more", "most",
  "other", "some", "such", "only", "own", "same", "very", "can", "will", "just", "should", "would", "could", "shall", "may", "might", "must", "now", "has", "have", "had", "having", "was",
  "were", "been", "being", "does", "did", "doing", "done", "its", "our", "ours", "out", "off", "again", "once", "also", "too", "per", "via", "yes", "let", "lets", "get", "got", "make",
  "made", "use", "used", "using", "add", "added", "new", "need", "needs", "want", "wants", "please", "one", "two", "etc", "his", "her", "him", "she", "itself", "between", "through",
  "during", "without", "within", "upon", "still", "yet", "whether", "because", "until", "against", "above", "below", "down", "further", "nor",
]);

/** The fewest texts compared at once for words to be weighed by how rare they are. */
export const CORPUS_WEIGHED = 3;
/** What a bare number weighs against a word as rare. */
export const NUMBER_WEIGHT = 0.5;

const hasDigit = (w: string) => /[0-9]/.test(w);

/**
 * A text's meaningful words: lower case, split at anything not a letter or a digit; at least three characters, or any
 * with a digit in it (`4a`, `7`); no stopword.
 */
export function tokens(text: string): Set<string> {
  const out = new Set<string>();
  // Letters with their combining marks and digits, as Rust's `char::is_alphanumeric` (Alphabetic or Numeric): "हिंदी"
  // stays one word, as the hub keeps it.
  for (const raw of text.split(/[^\p{Alphabetic}\p{N}]+/u)) {
    if (!raw) continue;
    const w = raw.toLowerCase();
    if ((Array.from(w).length >= 3 || hasDigit(w)) && !STOPWORDS.has(w)) out.add(w);
  }
  return out;
}

/** A row's words: its title alone, and its title with the rest. */
export interface Words {
  title: Set<string>;
  full: Set<string>;
}

export function wordsOf(title: string, rest = ""): Words {
  const t = tokens(title);
  const full = new Set(t);
  for (const w of tokens(rest)) full.add(w);
  return { title: t, full };
}

const isNumber = (w: string) => w.length > 0 && /^[0-9]+$/.test(w);

/** The texts compared at once, as how many of them hold each word. */
export class Corpus {
  readonly n: number;
  readonly df: Map<string, number>;
  constructor(texts: Iterable<Words> = []) {
    let n = 0;
    const df = new Map<string, number>();
    for (const words of texts) {
      n++;
      for (const w of words.full) df.set(w, (df.get(w) ?? 0) + 1);
    }
    this.n = n;
    this.df = df;
  }
  /** Every word weighing the same: two texts on their own. */
  static even(): Corpus {
    return new Corpus();
  }
  weighed(): boolean {
    return this.n >= CORPUS_WEIGHED;
  }
  /** `ln((n + 1) / (df + 1)) + 1`, halved for a bare number; 1 in a corpus too small to weigh. */
  private readonly weights = new Map<string, number>();
  weight(word: string): number {
    if (!this.weighed()) return 1;
    const had = this.weights.get(word);
    if (had !== undefined) return had;
    const df = this.df.get(word) ?? 0;
    const idf = Math.log((this.n + 1) / (df + 1)) + 1;
    const w = isNumber(word) ? idf * NUMBER_WEIGHT : idf;
    this.weights.set(word, w);
    return w;
  }
  /** Held by at most two texts, or by fewer than half of them. */
  distinctive(word: string): boolean {
    const df = this.df.get(word) ?? 0;
    return df <= 2 || df * 2 < this.n;
  }
  private readonly sums = new WeakMap<object, number>();
  /** A word set's whole weight, summed in sorted order (as the hub's sorted sets are) and kept for the set. */
  sumOf(words: ReadonlySet<string>): number {
    let v = this.sums.get(words);
    if (v === undefined) {
      v = this.weightOf([...words].sort());
      this.sums.set(words, v);
    }
    return v;
  }
  weightOf(words: Iterable<string>): number {
    let s = 0;
    for (const w of words) s += this.weight(w);
    return s;
  }
}

export interface Likeness {
  score: number;
  /** The shared words, rarest first, at most four. */
  shared: string[];
}

/** Weighted token-Jaccard and containment of two word sets, as the hub's `similarity_in`. */
export function similarityIn(a: ReadonlySet<string>, b: ReadonlySet<string>, corpus: Corpus): Likeness | null {
  if (a.size === 0 || b.size === 0) return null;
  // The shared words, walking the smaller set; in the order the hub's sorted sets give them, for ties.
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  const shared: string[] = [];
  for (const w of small) if (big.has(w)) shared.push(w);
  if (shared.length < 2) return null;
  shared.sort();
  if (corpus.weighed()) {
    const ownCode = (x: ReadonlySet<string>, y: ReadonlySet<string>) => {
      for (const w of x) if (hasDigit(w) && !y.has(w)) return true;
      return false;
    };
    if (ownCode(a, b) && ownCode(b, a) && !shared.some((w) => !isNumber(w) && corpus.distinctive(w))) return null;
  }
  // Each set's weight is summed once in sorted order, as the hub's sorted sets are (kept per set); the union's is the
  // two less what they share, exact for a set against itself (a score of 1) and equal to the hub's sum to a last-bit
  // rounding elsewhere.
  const sa = corpus.sumOf(a);
  const sb = corpus.sumOf(b);
  const common = corpus.weightOf(shared);
  const together = sa + sb - common;
  const lighter = Math.min(sa, sb);
  if (together <= 0 || lighter <= 0) return null;
  const smaller = Math.min(a.size, b.size);
  const jaccard = common / together;
  const containment = common / lighter;
  const contained = containment >= 0.5 && (smaller <= 6 || shared.length >= 3);
  if (jaccard < 0.35 && !contained) return null;
  shared.sort((x, y) => corpus.weight(y) - corpus.weight(x) || (x < y ? -1 : x > y ? 1 : 0));
  return { score: 0.5 * jaccard + 0.5 * containment, shared: shared.slice(0, 4) };
}

/** Two rows alike: titles against titles and whole texts against whole texts, the better of the two. */
export function like(a: Words, b: Words, corpus: Corpus): Likeness | null {
  const t = similarityIn(a.title, b.title, corpus);
  const f = similarityIn(a.full, b.full, corpus);
  if (t && f) return t.score >= f.score ? t : f;
  return t ?? f;
}
