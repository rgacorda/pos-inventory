/** Why two products look like the same one, surest first. */
export const DUPLICATE_REASONS = ['BARCODE', 'NAME', 'SIMILAR'] as const;
export type DuplicateReason = (typeof DUPLICATE_REASONS)[number];

export interface DuplicateCandidate {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
}

export interface DuplicateGroup<T> {
  reasons: DuplicateReason[];
  products: T[];
}

/** Units written in more than one way, with what one of them is worth. */
const UNITS: Record<string, [unit: string, times: number]> = {};
const unit = (name: string, times: number, spellings: string) => {
  for (const spelling of spellings.split(' ')) UNITS[spelling] = [name, times];
};
unit('ml', 1, 'ml mls milliliter milliliters millilitre millilitres');
unit('ml', 1000, 'l lt ltr ltrs liter liters litre litres');
unit('g', 1, 'g gm gms gr grs gram grams');
unit('g', 1000, 'kg kgs kilo kilos kilogram kilograms');
unit('pc', 1, 'pc pcs piece pieces');

interface Size {
  /** In the smallest unit, like "1500ml". */
  size: string;
  /** The number as it was typed, like "1.5". */
  typed: string;
  hasUnit: boolean;
}

/**
 * A name as words and sizes. Capitals, accents, punctuation, and the way a
 * size is written do not count: "Coke 1.5 L" reads the same as "COKE 1500ml".
 */
function readName(name: string) {
  const tokens =
    name
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      // "Lay's" is one word, and "1,000" is one number.
      .replace(/(?<=\p{L})['’](?=\p{L})|(?<=\d),(?=\d{3}(?!\d))/gu, '')
      .match(/\d+(?:\.\d+)?|\p{L}+/gu) ?? [];
  const parts: string[] = [];
  const words: string[] = [];
  const sizes: Size[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!/^\d/.test(token)) {
      words.push(token);
      parts.push(token);
      continue;
    }
    const measure = Object.hasOwn(UNITS, tokens[index + 1] ?? '')
      ? UNITS[tokens[index + 1]]
      : null;
    if (measure) index += 1;
    const amount = Number(token) * (measure?.[1] ?? 1);
    const size = `${Number(amount.toFixed(3))}${measure?.[0] ?? ''}`;
    sizes.push({ size, typed: String(Number(token)), hasUnit: !!measure });
    // Marked off, so "1/2" is not read as "12".
    parts.push(`|${size}|`);
  }
  return {
    words,
    sizes,
    /** The same for "Coca-Cola" and "Cocacola". */
    joined: parts.join(''),
    /** The same for "Soap Safeguard" and "Safeguard Soap". */
    sorted: [...parts].sort().join(' '),
  };
}

/** A scannable code without spaces or leading zeros, or null for "N/A" or 0. */
function readCode(value: string | null | undefined): string | null {
  const code = (value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!/[1-9]/.test(code)) return null;
  return /^\d+$/.test(code) ? code.replace(/^0+/, '') : code;
}

/** The barcode, and an SKU that is really a barcode. */
function codesOf(product: DuplicateCandidate): string[] {
  const sku = product.sku?.trim() ?? '';
  return [product.barcode, /^\d{8,14}$/.test(sku) ? sku : null].flatMap(
    (value) => readCode(value) ?? [],
  );
}

/** Letters to add, drop, replace, or swap to turn one word into the other. */
function editDistance(a: string, b: string): number {
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(
        last[j] + 1,
        row[j - 1] + 1,
        last[j - 1] + (same ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
      }
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length];
}

/** A word with everything it is compared by, worked out once. */
function readWord(word: string) {
  const withoutDoubles = (text: string) => text.replace(/(.)\1+/g, '$1');
  let letters = 0;
  for (const letter of word) letters |= 1 << (letter.charCodeAt(0) % 32);
  return {
    word,
    /** "Calamansi" and "Kalamansi" are the same word. */
    first: word[0] === 'k' ? 'c' : word[0],
    single: withoutDoubles(word),
    noVowels: withoutDoubles(word[0] + word.slice(1).replace(/[aeiou]/g, '')),
    sorted: [...word].sort().join(''),
    /** One bit for each letter in it. */
    letters,
  };
}
type Word = ReturnType<typeof readWord>;

function countBits(bits: number): number {
  let count = 0;
  for (let left = bits; left !== 0; left &= left - 1) count += 1;
  return count;
}

function sameWord(a: Word, b: Word): boolean {
  const [short, long] = a.word.length <= b.word.length ? [a, b] : [b, a];
  const { length } = short.word;
  if (length < 3 || short.first !== long.first) return false;
  const allowed = length < 5 ? 0 : length < 8 ? 1 : 2;
  // Letters the longer one does not have at all. Rules out nearly every pair.
  if (countBits(short.letters & ~long.letters) > allowed) return false;
  if (long.word === `${short.word}s` || short.single === long.single) {
    return true;
  }
  if (short.word === short.noVowels && short.word === long.noVowels) {
    return true;
  }
  if (length === 3) return false;
  if (length <= 5 && long.word.startsWith(short.word)) return true;
  if (length === 4) return short.sorted === long.sorted;
  return (
    long.word.length - length <= allowed &&
    editDistance(short.word, long.word) <= allowed
  );
}

/**
 * Whether two different words are likely the same one: misspelled, plural, or
 * shortened like "Choco" or "Wht". Other short words are kept apart, because
 * "Mint" and "Mini" are both real. The first letter always has to match.
 */
export function isSameWord(a: string, b: string): boolean {
  return sameWord(readWord(a), readWord(b));
}

/** The same whichever product comes first. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a} ${b}` : `${b} ${a}`;
}

/** Brands also written in short, which their spelling alone would not show. */
const SHORT_BRANDS = new Map([['dm', ['del', 'monte']]]);

/** How alike two names have to be, from 0 to 1. */
const ALIKE = 0.7;
/** The same size on both makes it likelier that an extra word means nothing. */
const ALIKE_IN_SIZE = 0.6;
/** A word that is not spelled the same counts for a little less. */
const NEARLY = 0.9;
/** What a size counts for, next to one for each letter. */
const SIZE_WEIGHT = 3;

interface SimilarPair {
  a: number;
  b: number;
  alike: number;
}

/**
 * Names that are almost the same: every word of one is in the other, which may
 * have a little more. A word swapped for another one is a different product
 * ("Canton Chili" and "Canton Kalamansi"), and so is another size. A name
 * without a size matches one with a size, unless that comes in several sizes.
 */
function findSimilarNames(
  names: Array<Pick<ReturnType<typeof readName>, 'words' | 'sizes'>>,
): SimilarPair[] {
  const written = names.map(({ words }) =>
    words.flatMap((word) => SHORT_BRANDS.get(word) ?? [word]),
  );
  // "Bear Brand" reads as "Bearbrand" when some other name writes it that way.
  const known = new Set(written.flat());
  const wordsOf = written.map((words) => {
    const result: string[] = [];
    for (let index = 0; index < words.length; index += 1) {
      const joined = words[index] + (words[index + 1] ?? '');
      if (index + 1 < words.length && known.has(joined)) {
        result.push(joined);
        index += 1;
      } else {
        result.push(words[index]);
      }
    }
    return result;
  });

  const sameWords = new Map<string, Set<string>>();
  const byLetter = new Map<string, Word[]>();
  for (const text of new Set(wordsOf.flat())) {
    const word = readWord(text);
    const others = byLetter.get(word.first) ?? [];
    const same = new Set<string>();
    for (const other of others) {
      if (!sameWord(word, other)) continue;
      same.add(other.word);
      sameWords.get(other.word)!.add(text);
    }
    sameWords.set(text, same);
    others.push(word);
    byLetter.set(word.first, others);
  }

  // Products by word, apart for each size, so only a few have to be compared.
  const NO_SIZE = '';
  const ANY_SIZE = '*';
  const typedSizes = names.map(({ sizes }) =>
    sizes
      .map(({ typed }) => typed)
      .sort()
      .join(' '),
  );
  const measuredSizes = names.map(({ sizes }) =>
    sizes
      .map(({ size }) => size)
      .sort()
      .join(' '),
  );
  const shelves = new Map<string, number[]>();
  const shelf = (size: string, word: string) =>
    shelves.get(`${size}|${word}`) ?? [];
  wordsOf.forEach((words, index) => {
    const sizes = names[index].sizes.length
      ? [ANY_SIZE, `t${typedSizes[index]}`, `m${measuredSizes[index]}`]
      : [NO_SIZE];
    for (const word of new Set(words)) {
      for (const size of new Set(sizes)) {
        const key = `${size}|${word}`;
        const list = shelves.get(key);
        if (!list) shelves.set(key, [index]);
        else list.push(index);
      }
    }
  });

  /** "1.5" matches "1.5L", but "60g" does not match "60ml". */
  const sizesAgree = (a: number, b: number) => {
    if (!names[a].sizes.length || !names[b].sizes.length) return true;
    if (measuredSizes[a] === measuredSizes[b]) return true;
    return (
      typedSizes[a] === typedSizes[b] &&
      (names[a].sizes.every((size) => !size.hasUnit) ||
        names[b].sizes.every((size) => !size.hasUnit))
    );
  };
  const letters = wordsOf.map((words) =>
    words.reduce((sum, word) => sum + word.length, 0),
  );
  const total = (index: number) =>
    letters[index] + names[index].sizes.length * SIZE_WEIGHT;

  /** How alike they are when b has every word of a, or 0. */
  const likeness = (a: number, b: number) => {
    const left = [...wordsOf[b]];
    let matched = 0;
    const take = (word: string, position: number, worth: number) => {
      matched += (word.length + left[position].length) * worth;
      left.splice(position, 1);
    };
    const inexact = wordsOf[a].filter((word) => {
      const position = left.indexOf(word);
      if (position < 0) return true;
      take(word, position, 1);
      return false;
    });
    for (const word of inexact) {
      const same = sameWords.get(word)!;
      const position = left.findIndex((other) => same.has(other));
      if (position < 0) return 0;
      take(word, position, NEARLY);
    }
    if (names[a].sizes.length && names[b].sizes.length) {
      matched += 2 * names[a].sizes.length * SIZE_WEIGHT;
    }
    return matched / (total(a) + total(b));
  };

  const found = new Map<string, SimilarPair>();
  /** The sizes a name without one was found in. */
  const sizesFor = new Map<number, Set<string>>();
  wordsOf.forEach((words, a) => {
    if (words.length === 0) return;
    const sizes = names[a].sizes.length
      ? [`m${measuredSizes[a]}`, `t${typedSizes[a]}`, NO_SIZE]
      : [NO_SIZE, ANY_SIZE];
    for (const size of sizes) {
      // Every word has to be there, so the rarest one finds all of them.
      const [rarest] = [...new Set(words)]
        .map((word) =>
          [word, ...sameWords.get(word)!].map((same) => shelf(size, same)),
        )
        .sort(
          (x, y) =>
            x.reduce((sum, list) => sum + list.length, 0) -
            y.reduce((sum, list) => sum + list.length, 0),
        );
      for (const b of rarest.flat()) {
        if (a === b || !sizesAgree(a, b)) continue;
        const alike = likeness(a, b);
        const sized = names[a].sizes.length && names[b].sizes.length;
        if (alike < (sized ? ALIKE_IN_SIZE : ALIKE)) continue;
        found.set(a < b ? `${a} ${b}` : `${b} ${a}`, { a, b, alike });
        for (const [none, other] of [
          [a, b],
          [b, a],
        ]) {
          if (names[none].sizes.length || !names[other].sizes.length) continue;
          const seen = sizesFor.get(none) ?? new Set();
          seen.add(measuredSizes[other]);
          sizesFor.set(none, seen);
        }
      }
    }
  });
  return [...found.values()].filter(
    ({ a, b }) =>
      !names[a].sizes.length === !names[b].sizes.length ||
      sizesFor.get(names[a].sizes.length ? b : a)!.size === 1,
  );
}

/**
 * Products that may be the same one entered more than once: they share a
 * barcode, have the same name written another way, or have almost the same name.
 * Names in different sizes never match. `different` holds the pairs somebody
 * already said are not duplicates, and `kept` the ones that stay together
 * however they look. A group with nothing else in common has no reasons.
 */
export function findDuplicates<T extends DuplicateCandidate>(
  products: T[],
  different: ReadonlySet<string> = new Set(),
  kept: ReadonlyArray<readonly [id: string, otherId: string]> = [],
): Array<DuplicateGroup<T>> {
  const parent = products.map((_, index) => index);
  const root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const links: Array<[index: number, reason: DuplicateReason]> = [];
  const link = (a: number, b: number, reason: DuplicateReason) => {
    if (different.has(pairKey(products[a].id, products[b].id))) return false;
    parent[root(a)] = root(b);
    links.push([a, reason]);
    return true;
  };
  const linkShared = (
    reason: DuplicateReason,
    keysOf: (index: number) => string[],
  ) => {
    const byKey = new Map<string, number[]>();
    products.forEach((_, index) => {
      for (const key of new Set(keysOf(index))) {
        const shared = byKey.get(key);
        if (!shared) byKey.set(key, [index]);
        else shared.push(index);
      }
    });
    for (const shared of byKey.values()) {
      for (let i = 1; i < shared.length; i += 1) {
        for (let j = 0; j < i; j += 1) link(shared[i], shared[j], reason);
      }
    }
  };

  const names = products.map((product) => readName(product.name ?? ''));
  linkShared('BARCODE', (index) => codesOf(products[index]));
  linkShared('NAME', (index) =>
    names[index].joined ? [names[index].joined] : [],
  );
  linkShared('NAME', (index) =>
    names[index].sorted ? [names[index].sorted] : [],
  );

  const sameName = (a: number, b: number) =>
    names[a].joined === names[b].joined || names[a].sorted === names[b].sorted;
  /** The closest match of each product, to list the likeliest ones first. */
  const closest = new Map<number, number>();
  for (const { a, b, alike } of findSimilarNames(names)) {
    if (sameName(a, b)) continue;
    if (!link(a, b, 'SIMILAR')) continue;
    for (const index of [a, b]) {
      closest.set(index, Math.max(closest.get(index) ?? 0, alike));
    }
  }

  const indexOf = new Map(products.map(({ id }, index) => [id, index]));
  for (const [id, otherId] of kept) {
    const a = indexOf.get(id);
    const b = indexOf.get(otherId);
    if (a !== undefined && b !== undefined) parent[root(a)] = root(b);
  }

  const groups = new Map<number, DuplicateGroup<T> & { alike: number }>();
  products.forEach((product, index) => {
    const key = root(index);
    const group = groups.get(key) ?? { reasons: [], products: [], alike: 0 };
    group.products.push(product);
    group.alike = Math.max(group.alike, closest.get(index) ?? 0);
    groups.set(key, group);
  });
  for (const [index, reason] of links) {
    const { reasons } = groups.get(root(index))!;
    if (!reasons.includes(reason)) reasons.push(reason);
  }
  const rank = (reason: DuplicateReason) => DUPLICATE_REASONS.indexOf(reason);
  /** Groups that are only kept together come last. */
  const surest = ([reason]: DuplicateReason[]) =>
    reason ? rank(reason) : DUPLICATE_REASONS.length;
  return [...groups.values()]
    .filter((group) => group.products.length > 1)
    .map(({ reasons, products: found, alike }) => ({
      reasons: reasons.sort((a, b) => rank(a) - rank(b)),
      products: found.sort((a, b) => a.name.localeCompare(b.name)),
      alike,
    }))
    .sort(
      (a, b) =>
        surest(a.reasons) - surest(b.reasons) ||
        b.alike - a.alike ||
        a.products[0].name.localeCompare(b.products[0].name),
    )
    .map(({ reasons, products: found }) => ({ reasons, products: found }));
}
