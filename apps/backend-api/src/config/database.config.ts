import { registerAs } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { NonNegativeStock1797897600000 } from '../migrations/1797897600000-non-negative-stock';
import { BulkPricing1798070400000 } from '../migrations/1798070400000-bulk-pricing';
import { PriceChanges1797984000000 } from '../migrations/1797984000000-price-changes';
import { CountTime1797897800000 } from '../migrations/1797897800000-count-time';
import { SaleTime1798156800000 } from '../migrations/1798156800000-sale-time';
import { StockMoved1798243200000 } from '../migrations/1798243200000-stock-moved';
import { ProductDuplicates1798588800000 } from '../migrations/1798588800000-product-duplicates';
import { ProductDuplicatesKept1798675200000 } from '../migrations/1798675200000-product-duplicates-kept';
import { ProductBundles1798761600000 } from '../migrations/1798761600000-product-bundles';
import { PromoProducts1798848000000 } from '../migrations/1798848000000-promo-products';
import { ClientRequestIds1797897700000 } from '../migrations/1797897700000-client-request-ids';

export default registerAs(
  'database',
  (): TypeOrmModuleOptions => ({
    type: 'postgres',
    url: process.env.DATABASE_URL,
    entities: [__dirname + '/../**/*.entity{.ts,.js}'],
    // Applied once each at startup, before synchronize.
    migrations: [
      NonNegativeStock1797897600000,
      ClientRequestIds1797897700000,
      CountTime1797897800000,
      PriceChanges1797984000000,
      BulkPricing1798070400000,
      SaleTime1798156800000,
      StockMoved1798243200000,
      ProductDuplicates1798588800000,
      ProductDuplicatesKept1798675200000,
      ProductBundles1798761600000,
      PromoProducts1798848000000,
    ],
    migrationsRun: true,
    synchronize:
      process.env.TYPEORM_SYNCHRONIZE === 'true' ||
      process.env.NODE_ENV === 'development',
    logging: process.env.NODE_ENV === 'development',
    // Connection pool configuration for handling multiple POS terminal polling
    extra: {
      max: 20, // Maximum pool size
      min: 5, // Minimum pool size
      idleTimeoutMillis: 30000, // Close idle connections after 30s
      connectionTimeoutMillis: 5000, // Fail fast if can't get connection
    },
  }),
);
