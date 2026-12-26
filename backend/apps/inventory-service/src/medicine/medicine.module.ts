import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { MedicineController } from './medicine.controller';
import { MedicineService } from './medicine.service';
import { RecommendationService } from './recommendation.service';
import { ProductReviewController } from './product-review.controller';
import { ProductReviewService } from './product-review.service';
import { AllergyCheckService } from './allergy-check.service';
import { Medicine, MedicineSchema } from './schemas/medicine.schema';
import { ProductReview, ProductReviewSchema } from './schemas/product-review.schema';
import { MedicineBatch, MedicineBatchSchema } from './schemas/medicine-batch.schema';
import { MedicineLocation, MedicineLocationSchema } from './schemas/medicine-location.schema';
import { BranchInventory, BranchInventorySchema } from './schemas/branch-inventory.schema';
import { BranchStockBalance, BranchStockBalanceSchema } from './schemas/branch-stock-balance.schema';
import { InventoryCheck, InventoryCheckSchema } from './schemas/inventory-check.schema';
import { InventoryTransaction, InventoryTransactionSchema } from '../purchase/schemas/inventory-transaction.schema';
import { DispatchOrder, DispatchOrderSchema } from '../dispatch/schemas/dispatch-order.schema';
import { SearchHistory, SearchHistorySchema } from './schemas/search-history.schema';
import { NationalPharmaModule } from '../national-pharma/national-pharma.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Medicine.name, schema: MedicineSchema },
      { name: ProductReview.name, schema: ProductReviewSchema },
      { name: MedicineBatch.name, schema: MedicineBatchSchema },
      { name: MedicineLocation.name, schema: MedicineLocationSchema },
      { name: BranchInventory.name, schema: BranchInventorySchema },
      { name: BranchStockBalance.name, schema: BranchStockBalanceSchema },
      { name: InventoryCheck.name, schema: InventoryCheckSchema },
      { name: InventoryTransaction.name, schema: InventoryTransactionSchema },
      { name: DispatchOrder.name, schema: DispatchOrderSchema },
      { name: SearchHistory.name, schema: SearchHistorySchema },
    ]),
    NationalPharmaModule,
  ],
  controllers: [MedicineController, ProductReviewController],
  providers: [MedicineService, RecommendationService, ProductReviewService, AllergyCheckService],
  exports: [MongooseModule, RecommendationService, ProductReviewService, AllergyCheckService],
})
export class MedicineModule {}
