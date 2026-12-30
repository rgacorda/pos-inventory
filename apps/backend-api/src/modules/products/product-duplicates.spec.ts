import { findDuplicates, isSameWord, pairKey } from './product-duplicates';

const product = (
  id: string,
  name: string,
  barcode: string | null = null,
  sku = `SKU-${id}`,
) => ({ id, name, barcode, sku });

/** Whether two names alone make a match, and why. */
const reasonFor = (a: string, b: string) =>
  findDuplicates([product('1', a), product('2', b)])[0]?.reasons ?? null;

describe('possible duplicate products', () => {
  it.each([
    ['Coke 1.5L', 'COKE 1.5 L'],
    ['Coke 1.5 Liter', 'Coke 1500ml'],
    ['Rice 1 kg', 'Rice 1,000 g'],
    ['Coca-Cola 1L', 'Cocacola 1 l'],
    ['Safeguard Soap 60g', 'Soap, Safeguard (60 g)'],
    ["Lay's Classic", 'Lays  classic'],
    ['Jalapeño Chips', 'jalapeno chips'],
    ['Salt & Pepper', 'Salt and Pepper'],
    ['Eggs 12 pcs', 'Eggs 12pc'],
  ])('reads %s and %s as the same name', (a, b) => {
    expect(reasonFor(a, b)).toEqual(['NAME']);
  });

  it.each([
    // Misspelled, plural, or shortened words, also several of them.
    ['Safeguard Soap 60g', 'Safegaurd Soap 60g'],
    ['Safeguard Soap', 'Safegaurd Saop'],
    ['Lucky Me Noodle', 'LuckyMe Noodles'],
    ['Coca Cola 1L', 'Coca Colla 1L'],
    ['Rebisco Chocolate 32g', 'Rebisco Choco 32g'],
    ['Marker White', 'Marker Wht'],
    ['Lucky Me Kalamansi 80g', 'Lucky Me Calamansi 80g'],
    // A little more in one of them.
    ['Kopiko Brown 25g', 'Kopiko Brown Coffee 25g'],
    ['Pancit Canton Kalamansi 80g', 'Lucky Me Pancit Canton Kalamansi 80g'],
    ['Joy Lemon 250ml', 'Joy Dishwashing Lemon 250ml'],
    ['Bearbrand Milk 33g', 'Bear Brand 33g'],
    ['Safeguard White 60g', 'Safegard White Soap 60 g'],
    // A brand written in short.
    ['DM', 'DEL MONTE'],
    ['DM Pineapple Juice 240ml', 'Del Monte Pineapple Juice 240 ml'],
    ['DM Tomato Sauce 1kg', 'DELMONTE Tomato Sauce 1000g'],
    ['Ketchup DM 320g', 'Del Monte Ketchup 320g'],
    ['DM Spaghetti 900g', 'Del Monte Spagheti Pasta 900g'],
    // The size or its unit left out.
    ['Skyflakes 25g', 'Skyflakes'],
    ['Mountain Dew 1.5L', 'Mountan Dew 1.5'],
  ])('finds that %s and %s are almost the same', (a, b) => {
    expect(reasonFor(a, b)).toEqual(['SIMILAR']);
    expect(reasonFor(b, a)).toEqual(['SIMILAR']);
  });

  it.each([
    // Another size or count.
    ['Coke 500ml', 'Coke 1L'],
    ['Coke 500ml', 'Coke 500g'],
    ['Coke 1.5L', 'Coke 15L'],
    ['Pipe 1/2', 'Pipe 12'],
    ['Coke 1L', 'Coke 1L x 12'],
    ['Shampoo 0902', 'Shampoo 1470'],
    // One word swapped for another: a flavor, a color, a brand.
    ['Pancit Canton Kalamansi', 'Pancit Canton Chili'],
    ['Safeguard White 60g', 'Safeguard Pink 60g'],
    ['Argentina Meat Loaf 150g', 'CDO Meat Loaf 150g'],
    ['Halls Mint', 'Halls Mini'],
    ['Red Marker', 'Rad Marker'],
    ['DM Pineapple Juice 240ml', 'Del Monte Orange Juice 240ml'],
    ['DM Ketchup 320g', 'UFC Ketchup 320g'],
    // The same brand in short, in another size.
    ['DM Ketchup 320g', 'Del Monte Ketchup 1kg'],
    // Too much more to be the same.
    ['Coke', 'Coke Zero'],
    ['Lucky Me', 'Lucky Me Beef Noodles'],
    ['***', '---'],
  ])('keeps %s and %s apart', (a, b) => {
    expect(reasonFor(a, b)).toBeNull();
    expect(reasonFor(b, a)).toBeNull();
  });

  it('matches a name without a size only when there is one size to match', () => {
    const groups = (...names: string[]) =>
      findDuplicates(names.map((name, index) => product(String(index), name)));
    expect(groups('Coke', 'Coke 1L')).toHaveLength(1);
    expect(groups('Coke', 'Coke 1L', 'Coke 1000 ml')[0].products).toHaveLength(
      3,
    );
    // Otherwise it would put every size in one group.
    expect(groups('Coke', 'Coke 1L', 'Coke 500ml')).toEqual([]);
  });

  it('puts every way to write a brand in one group', () => {
    const groups = findDuplicates([
      product('1', 'DM Ketchup 320g'),
      product('2', 'Del Monte Ketchup 320g'),
      product('3', 'Delmonte Ketchup 320g'),
      product('4', 'DM Ketchup 1kg'),
    ]);
    expect(groups.map(({ products }) => products.map(({ id }) => id))).toEqual([
      ['2', '3', '1'],
    ]);
  });

  it('lists the closest names first', () => {
    const groups = findDuplicates([
      product('1', 'Joy Lemon 250ml'),
      product('2', 'Joy Dishwashing Lemon 250ml'),
      product('3', 'Piattos Cheese 40g'),
      product('4', 'Piatos Cheese 40g'),
    ]);
    expect(groups.map((group) => group.products[0].id)).toEqual(['4', '2']);
  });

  it('matches barcodes however they were typed in', () => {
    const group = (a: string | null, b: string | null, sku?: string) =>
      findDuplicates([
        product('1', 'Apple', a),
        product('2', 'Zebra', b, sku),
      ])[0]?.reasons ?? null;
    expect(group('4800016123456', ' 4800016-123456 ')).toEqual(['BARCODE']);
    // A 12-digit code is the 13-digit one without its first zero.
    expect(group('012345678905', '12345678905')).toEqual(['BARCODE']);
    expect(group('4800016123456', null, '4800016123456')).toEqual(['BARCODE']);
    expect(group('4800016123456', '4800016123457')).toBeNull();
    for (const empty of [null, '', '0', '0000', 'N/A', '-']) {
      expect(group(empty, empty)).toBeNull();
    }
    // A short number as SKU is a running number, not a barcode.
    expect(group('1001', null, '1001')).toBeNull();
  });

  it('puts everything that belongs together in one group, surest first', () => {
    const groups = findDuplicates([
      product('1', 'Vanila Wafer'),
      product('2', 'Vanilla Wafer'),
      product('3', 'Bear Brand 300g', '480001'),
      product('4', 'Bearbrand 300 g'),
      product('5', 'Powdered milk', '480001'),
      product('6', 'Something else'),
    ]);
    expect(
      groups.map(({ reasons, products }) => [
        reasons,
        products.map(({ id }) => id),
      ]),
    ).toEqual([
      [
        ['BARCODE', 'NAME'],
        ['3', '4', '5'],
      ],
      [['SIMILAR'], ['1', '2']],
    ]);
  });

  it('leaves out pairs already marked as different', () => {
    const products = [
      product('1', 'Bear Brand'),
      product('2', 'Bearbrand'),
      product('3', 'bear brand'),
    ];
    const ids = (different: string[]) =>
      findDuplicates(products, new Set(different)).map((group) =>
        group.products.map(({ id }) => id).sort(),
      );
    expect(ids([])).toEqual([['1', '2', '3']]);
    expect(ids([pairKey('2', '1'), pairKey('2', '3')])).toEqual([['1', '3']]);
    expect(
      ids([pairKey('1', '2'), pairKey('2', '3'), pairKey('3', '1')]),
    ).toEqual([]);
  });

  it('keeps products together that no longer look alike', () => {
    const products = [
      product('1', 'Coke 1.5L'),
      product('2', 'Milo 24g'),
      product('3', 'Bear Brand'),
      product('4', 'bearbrand'),
    ];
    const found = (kept: Array<[string, string]>, different: string[] = []) =>
      findDuplicates(products, new Set(different), kept).map((group) => [
        group.reasons,
        group.products.map(({ id }) => id).sort(),
      ]);
    // Last, because nothing says they are the same. An archived one is absent.
    expect(
      found([
        ['1', '2'],
        ['1', 'archived'],
      ]),
    ).toEqual([
      [['NAME'], ['3', '4']],
      [[], ['1', '2']],
    ]);
    expect(found([['2', '3']])).toEqual([[['NAME'], ['2', '3', '4']]]);
    expect(found([['3', 'archived']], [pairKey('3', '4')])).toEqual([]);
  });

  it('knows the same word from another one', () => {
    for (const [a, b] of [
      ['orange', 'ornage'],
      ['chocolate', 'choclate'],
      ['soap', 'saop'],
      ['straw', 'strawberry'],
      ['strwbry', 'strawberry'],
      ['coco', 'koko'],
    ]) {
      expect([a, b, isSameWord(a, b)]).toEqual([a, b, a !== 'coco']);
    }
    for (const [a, b] of [
      ['mint', 'mind'],
      ['a', 'as'],
      ['red', 'reef'],
      ['blue', 'glue'],
      ['small', 'large'],
    ]) {
      expect([a, b, isSameWord(a, b)]).toEqual([a, b, false]);
    }
  });

  it('stays quick with a large catalog', () => {
    const brands = ['Safeguard', 'Palmolive', 'Colgate', 'Lucky', 'Magnolia'];
    const kinds = ['Soap', 'Shampoo', 'Noodles', 'Coffee', 'Biscuit', 'Juice'];
    const word = (i: number) =>
      [i % 26, i % 21, i % 19, i % 17, i % 13]
        .map((n) => String.fromCharCode(97 + n))
        .join('');
    const time = (nameOf: (i: number) => string) => {
      const products = Array.from({ length: 10_000 }, (_, i) =>
        product(String(i), nameOf(i), String(4800000000000 + i)),
      );
      const start = performance.now();
      findDuplicates(products);
      return performance.now() - start;
    };
    // Many different words, and the same few words in many sizes.
    expect(
      time((i) => `${brands[i % 5]} ${kinds[i % 6]} ${word(i)} ${i % 40}g`),
    ).toBeLessThan(3000);
    expect(time((i) => `${brands[i % 5]} ${kinds[i % 6]} ${i}g`)).toBeLessThan(
      3000,
    );
    expect(time((i) => `${brands[i % 5]} ${word(i)}`)).toBeLessThan(3000);
  });
});
