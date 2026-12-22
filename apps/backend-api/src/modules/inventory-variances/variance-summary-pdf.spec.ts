import {
  collapseSummaryRows,
  printReference,
  rowsFromPdfPage,
} from './variance-summary-pdf';

function item(str: string, x: number, y: number, width: number, height?: number) {
  return { str, x, y, width, height };
}

describe('variance summary PDF rows', () => {
  const header = [
    item('PRODUCT', 39.6, 632.1, 39.1),
    item('STOCK AT COUNT', 195.8, 632.1, 70.5),
    item('NEW STOCK', 277.6, 632.1, 48.3),
    item('DIFFERENCE', 337.3, 632.1, 50.8),
    item('UNIT COST', 399.5, 632.1, 43),
    item('POTENTIAL COST', 453.8, 632.1, 69.4),
    item('UPDATED', 534.5, 632.1, 37.7),
  ];

  it('pairs each SKU with the counted new stock, not the stock at count', () => {
    const rows = rowsFromPdfPage([
      ...header,
      item('NISSIN RAMEN BEEF SPiCY 72/62G', 39.6, 578.7, 141.9),
      item('22', 257.3, 578.7, 9.3),
      item('27', 316.9, 578.7, 9.3),
      item('+5', 378.9, 578.7, 9.5),
      item('NIS43', 39.6, 569.7, 21.2),
      item('7506 CREAM-O VANILLA PACK', 39.6, 416.3, 123.4),
      item('493', 252.6, 416.3, 13.9),
      item('37', 316.9, 416.3, 9.3),
      item('-456', 371.7, 416.3, 16.7),
      item('CRE03Y', 39.6, 407.3, 29.7),
    ]);

    expect(rows.rows).toEqual([
      { sku: 'NIS43', name: 'NISSIN RAMEN BEEF SPiCY 72/62G', quantity: 27, stockAtCount: 22 },
      { sku: 'CRE03Y', name: '7506 CREAM-O VANILLA PACK', quantity: 37, stockAtCount: 493 },
    ]);
  });

  it('joins a SKU that wraps onto a second line', () => {
    const rows = rowsFromPdfPage([
      ...header,
      item('STING ENERGY DRINK', 39.6, 749.4, 120, 8.33),
      item('321', 316.9, 749.4, 14, 8.33),
      item('STRAWBERRY 290ML', 39.6, 739.7, 90, 8.33),
      item('STING ENERGY DRINK STRAWBERRY', 39.6, 730.6, 140, 7.63),
      item('290ML', 39.6, 722.3, 30, 7.63),
      item('STIR FRY CHEESY SPICY', 39.6, 704.3, 110, 8.33),
      item('4', 321.6, 704.3, 4.6, 8.33),
      item('STIR1', 39.6, 695.3, 30, 7.63),
    ]);

    expect(rows.rows[0]).toEqual({
      sku: 'STING ENERGY DRINK STRAWBERRY 290ML',
      name: 'STING ENERGY DRINK STRAWBERRY 290ML',
      quantity: 321,
      stockAtCount: null,
    });
  });

  it('uses the SKU under a wrapped product name', () => {
    const rows = rowsFromPdfPage([
      ...header,
      item('8406 WAFRETS BAR CHOCOLATE', 39.6, 389.3, 140),
      item('1', 321.6, 389.3, 4.6),
      item('pack', 39.6, 379.6, 24),
      item('WAF81', 39.6, 370.5, 30),
    ]);

    expect(rows.rows).toEqual([
      {
        sku: 'WAF81',
        name: '8406 WAFRETS BAR CHOCOLATE pack',
        quantity: 1,
        stockAtCount: null,
      },
    ]);
  });

  it('keeps a SKU that contains a space', () => {
    const rows = rowsFromPdfPage([
      ...header,
      item('0.9% NaCl 50ml', 39.6, 470.5, 61.6),
      item('9', 261.9, 470.5, 4.6),
      item('9', 321.6, 470.5, 4.6),
      item('0', 383.7, 470.5, 4.6),
      item('OLPHNaCl 50ml', 39.6, 461.4, 56.4),
    ]);

    expect(rows.rows).toEqual([
      { sku: 'OLPHNaCl 50ml', name: '0.9% NaCl 50ml', quantity: 9, stockAtCount: 9 },
    ]);
  });

  it('reuses column positions on a later page that has no header', () => {
    const header = rowsFromPdfPage([
      item('PRODUCT', 39.6, 632.1, 39.1),
      item('STOCK AT COUNT', 195.8, 632.1, 70.5),
      item('NEW STOCK', 277.6, 632.1, 48.3),
      item('DIFFERENCE', 337.3, 632.1, 50.8),
    ]);
    const next = rowsFromPdfPage(
      [
        item('ADVIL LIQUIDGEL', 39.6, 749.4, 80),
        item('30', 257.3, 749.4, 9.3),
        item('30', 316.9, 749.4, 9.3),
        item('0', 383.7, 749.4, 4.6),
        item('DYNAADV', 39.6, 740.4, 40),
      ],
      header.headers,
    );
    expect(next.rows).toEqual([
      { sku: 'DYNAADV', name: 'ADVIL LIQUIDGEL', quantity: 30, stockAtCount: 30 },
    ]);
  });

  it('reads when the summary was printed', () => {
    expect(
      printReference('InventoryPrint reference 2026-12-22T06:33:21.123ZCounted'),
    ).toEqual(new Date('2026-12-22T06:33:21.123Z'));
    expect(printReference('Printed 12/22/2026, 2:33:21 PM')).toBeNull();
  });

  it('refuses a SKU printed twice with a different stock at count', () => {
    const row = { sku: 'A', name: 'A', quantity: 5 };
    const result = collapseSummaryRows([
      { ...row, stockAtCount: 4 },
      { ...row, stockAtCount: 6 },
    ]);
    expect(result).toEqual({ rows: [], conflicts: ['A'] });
  });

  it('ignores a page that is not the product table', () => {
    expect(
      rowsFromPdfPage([
        item('Amount each person would pay', 34, 744, 180),
        item('Juvy', 40, 700, 30),
      ]).rows,
    ).toEqual([]);
  });
});
